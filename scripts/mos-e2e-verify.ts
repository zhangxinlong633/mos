/**
 * 生产全链路一键验收脚本：
 * 串联上线门禁、双向 TLS 强制拒绝、网关安全边界、任务 S3 代理隔离、跨机升级口、
 * 未授权拒止、端到端任务+存储核实（task-storage-run）以及本机内存/CPU/延迟稳定性红线。
 *
 * 用法：bun scripts/mos-e2e-verify.ts [--prod] [--skip-task] [--json]
 */
import { spawnSync } from "node:child_process";
import { openClient, serviceOrigin } from "../src/client.ts";
import {
  evaluateStabilityChecks,
  formatVerifyReport,
  summarizeChecks,
  type VerifyCheck,
} from "../src/e2e-verify.ts";
import { mosFetch, mosScheme } from "../src/tls-fetch.ts";

const root = import.meta.dir + "/..";
const { env } = await openClient(root);
const prod = process.argv.includes("--prod");
const skipTask = process.argv.includes("--skip-task");
const asJson = process.argv.includes("--json");
const checks: VerifyCheck[] = [];

function runCmd(args: string[], extraEnv?: Record<string, string>) {
  const t0 = Date.now();
  const res = spawnSync(args[0]!, args.slice(1), {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...extraEnv },
  });
  return { code: res.status ?? 1, out: (res.stdout || "").trim(), err: (res.stderr || "").trim(), ms: Date.now() - t0 };
}

function readLocalProcMetric(pattern: string): { rssMiB?: number; cpuPct?: number } {
  const res = spawnSync("ps", ["-eo", "pcpu,rss,args"], { encoding: "utf8" });
  if (res.status !== 0) return {};
  for (const line of (res.stdout || "").split("\n")) {
    if (!line.includes(pattern)) continue;
    const m = line.trim().match(/^([\d.]+)\s+(\d+)\s+/);
    if (!m) continue;
    return { cpuPct: Number(m[1]), rssMiB: Number(m[2]) / 1024 };
  }
  return {};
}

// 1. 上线门禁预检
const pre = runCmd(["bun", "scripts/mos-preflight.ts", ...(prod ? ["--prod"] : [])]);
checks.push({
  id: "preflight",
  group: "preflight",
  title: `上线门禁预检 (${prod ? "prod" : "local"})`,
  ok: pre.code === 0,
  ms: pre.ms,
  detail: (pre.out.split("\n")[0] || pre.err || `exit=${pre.code}`).trim(),
});

// 2. s3dfs 健康响应延迟 + mTLS 强制校验
const s3Origin = serviceOrigin(env, "s3dfs");
const recOrigin = serviceOrigin(env, "record");
const tHealth = Date.now();
const s3Res = await mosFetch(env, `${s3Origin}/_s3dfs/health`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
const healthMs = Date.now() - tHealth;
const s3Body = s3Res ? ((await s3Res.json().catch(() => ({}))) as { ok?: boolean; lost?: number; liveBlocks?: number }) : {};
checks.push({
  id: "s3dfs.health",
  group: "mtls",
  title: "分布式 FS 健康",
  ok: Boolean(s3Res?.ok && s3Body.ok && (s3Body.lost ?? 0) === 0),
  ms: healthMs,
  detail: s3Res ? `HTTP ${s3Res.status} lost=${s3Body.lost ?? "?"} liveBlocks=${s3Body.liveBlocks ?? "?"}` : "不可达",
});

if (env.MOS_TLS === "1") {
  const plainRec = recOrigin.replace(/^https:/, "http:");
  const plainS3 = s3Origin.replace(/^https:/, "http:");
  for (const [id, title, url] of [
    ["mtls.plain-record", "记录库拒绝明文 HTTP", `${plainRec}/_dleveldb/chord/ping`],
    ["mtls.plain-s3dfs", "s3dfs 拒绝明文 HTTP", `${plainS3}/_s3dfs/health`],
    ["mtls.nocert-record", "记录库拒绝无客户端证书 HTTPS", `${recOrigin}/_dleveldb/chord/ping`],
    ["mtls.nocert-s3dfs", "s3dfs 拒绝无客户端证书 HTTPS", `${s3Origin}/_s3dfs/health`],
  ] as const) {
    const rejected = await fetch(url, { signal: AbortSignal.timeout(2000) })
      .then(() => false)
      .catch(() => true);
    checks.push({ id, group: "mtls", title, ok: rejected, detail: rejected ? "已拒绝" : "竟然放行了" });
  }
}

// 3. 任务专用 S3 代理封死 /_s3dfs/（如配置了独立 MOS_TASK_S3_BASE）
const taskS3 = env.MOS_TASK_S3_BASE?.trim().replace(/\/$/, "");
if (taskS3 && taskS3 !== s3Origin) {
  const st = await fetch(`${taskS3}/_s3dfs/health`, { signal: AbortSignal.timeout(3000) })
    .then((r) => r.status)
    .catch(() => 0);
  checks.push({
    id: "gateway.task-s3-admin-block",
    group: "gateway",
    title: "任务 S3 代理拦截 /_s3dfs/",
    ok: st === 403 || st === 404,
    detail: `HTTP ${st}`,
  });
}

// 4. 网关安全边界（鉴权、防 SSRF、CORS、节点升级口）
const gwPort = env.CLIENT_PORT ?? "9780";
const gwOrigin = `${mosScheme(env)}://127.0.0.1:${gwPort}`;
const gwToken = env.MOS_GATEWAY_TOKEN?.trim() ?? "";
const stardustToken = env.STARDUST_TOKEN?.trim() ?? "";

const gwHealth = await mosFetch(env, `${gwOrigin}/health`, { signal: AbortSignal.timeout(3000) }).catch(() => null);
checks.push({
  id: "gateway.health",
  group: "gateway",
  title: "网关探活",
  ok: Boolean(gwHealth?.ok),
  detail: gwHealth ? `HTTP ${gwHealth.status}` : "不可达",
});

if (gwToken || env.MOS_LOGIN === "1") {
  const unauth = await mosFetch(env, `${gwOrigin}/api/tasks`, { signal: AbortSignal.timeout(3000) }).catch(() => null);
  checks.push({
    id: "gateway.unauth-tasks",
    group: "gateway",
    title: "网关未认证拦截 /api/tasks",
    ok: unauth?.status === 401,
    detail: `HTTP ${unauth?.status ?? 0}`,
  });

  const proxyCtrl = await mosFetch(env, `${gwOrigin}/proxy/http/9740/v1/jobs`, {
    headers: gwToken ? { authorization: `Bearer ${gwToken}` } : undefined,
    signal: AbortSignal.timeout(3000),
  }).catch(() => null);
  checks.push({
    id: "gateway.ssrf-block",
    group: "gateway",
    title: "网关代理拦截控制面端口 9740",
    ok: proxyCtrl?.status === 401 || proxyCtrl?.status === 403,
    detail: `HTTP ${proxyCtrl?.status ?? 0}`,
  });

  const corsRes = await mosFetch(env, `${gwOrigin}/api/status`, {
    headers: { origin: "http://evil.example" },
    signal: AbortSignal.timeout(3000),
  }).catch(() => null);
  const acao = corsRes?.headers.get("access-control-allow-origin") ?? null;
  checks.push({
    id: "gateway.cors",
    group: "gateway",
    title: "网关拒绝恶意跨域来源",
    ok: acao === null,
    detail: acao ? `返回了 ${acao}` : "未回显恶意 Origin",
  });
}

if (stardustToken && stardustToken !== "local") {
  const rollout = await mosFetch(env, `${gwOrigin}/api/rollout/node`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(gwToken ? { authorization: `Bearer ${gwToken}` } : {}),
      "x-mos-node-token": stardustToken,
    },
    body: JSON.stringify({ action: "idle" }),
    signal: AbortSignal.timeout(3000),
  }).catch(() => null);
  const body = rollout ? ((await rollout.json().catch(() => ({}))) as { ok?: boolean; nodeId?: string; active?: number }) : {};
  checks.push({
    id: "gateway.rollout-idle",
    group: "gateway",
    title: "节点令牌调用滚动升级口",
    ok: Boolean(rollout?.ok && body.ok),
    detail: rollout ? `HTTP ${rollout.status} node=${body.nodeId ?? "?"} active=${body.active ?? "?"}` : "不可达",
  });
}

// 5. 未授权主体拒止（MOS_AUTHZ=1 时）
if (env.MOS_AUTHZ === "1") {
  const t0 = Date.now();
  const proc = spawnSync("bun", ["src/operate.ts"], {
    cwd: root,
    input: JSON.stringify({ op: "submit", program: "programs/echo.json" }) + "\n",
    encoding: "utf8",
    env: { ...process.env, MOS_CALLER: "e2e-unauth-probe" },
  });
  checks.push({
    id: "authz.deny-unauth",
    group: "task",
    title: "未授权主体提交被拒",
    ok: proc.status !== 0,
    ms: Date.now() - t0,
    detail: (proc.stderr || proc.stdout || `exit=${proc.status}`).trim().slice(0, 120),
  });
}

// 6. 端到端任务 + 业务文件交接 + 幂等
if (!skipTask) {
  const caller = env.MOS_CALLER?.trim() || "console";
  const e2e = runCmd(["bun", "scripts/task-storage-run.ts"], { MOS_CALLER: caller });
  checks.push({
    id: "task.e2e-storage",
    group: "task",
    title: "端到端任务与文件核实 (task-storage-run)",
    ok: e2e.code === 0,
    ms: e2e.ms,
    detail: (e2e.out || e2e.err || `exit=${e2e.code}`).split("\n").pop()?.trim() ?? "",
  });
}

// 7. 本机稳定性基线（响应延迟、s3dfs-api 内存、记录库常驻 CPU）
const s3Proc = readLocalProcMetric("apps/api/dist/main.js");
const recProc = readLocalProcMetric("deps/dleveldb/packages/dleveldb/src/cli.ts");
checks.push(
  ...evaluateStabilityChecks({
    healthMs: s3Res?.ok ? healthMs : undefined,
    s3dfsRssMiB: s3Proc.rssMiB,
    recordCpuPct: recProc.cpuPct,
  }),
);

const summary = summarizeChecks(prod ? "prod" : "local", checks);
if (asJson) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(formatVerifyReport(summary));
}
if (!summary.ok) process.exit(1);
