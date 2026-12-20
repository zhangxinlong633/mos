/**
 * 给 Neo / 值班用的细分排查。
 * 用法：bun scripts/mos-diag.ts [all|kvdb|fs|tasks|neo]
 * 输出给人看的中文要点，带少量可定位字段（不含密钥）。
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { getRecord, listTasks, listWorkers, openClient, s3dfsHealth, scanRecordKeys, serviceOrigin } from "../src/client.ts";
import { summarizeWorkers } from "../src/worker-health.ts";
import { mosFetch, mosScheme } from "../src/tls-fetch.ts";
import { memberStore } from "../src/member-store.ts";
import { capacityText, readMemberTable, sameCapacity, type Member } from "../src/membership.ts";
import { capacityMismatches } from "../src/task-placement.ts";
import { formatAuditLine, sortAuditEntries, type AuditEntry } from "../src/audit.ts";
import { isRetired, isStale, type NodeIdentity } from "../src/node-identity.ts";

const root = resolve(import.meta.dir, "..");
const { env, namespace } = await openClient(root);
const argvParts = process.argv.slice(2).map((a) => a.toLowerCase());
const wantFull = argvParts.includes("full") || process.env.MOS_DIAG_FULL === "1";
const part = (argvParts.find((a) => a !== "full") || "all").toLowerCase();

const NO_COLOR = Boolean(process.env.NO_COLOR);
const c = NO_COLOR
  ? { reset: "", bold: "", dim: "", green: "", red: "", cyan: "" }
  : { reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m", green: "\x1b[32m", red: "\x1b[31m", cyan: "\x1b[36m" };

async function probe(url: string, headers?: Record<string, string>): Promise<{
  reach: boolean;
  status: number;
  ms: number;
  body: unknown;
}> {
  const t0 = Date.now();
  try {
    const res = await mosFetch(env, url, { headers, signal: AbortSignal.timeout(2500) });
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      body = text.slice(0, 400);
    }
    return { reach: true, status: res.status, ms: Date.now() - t0, body };
  } catch (err) {
    return {
      reach: false,
      status: 0,
      ms: Date.now() - t0,
      body: err instanceof Error ? err.message : String(err),
    };
  }
}

function asRecord(body: unknown): Record<string, unknown> {
  return body && typeof body === "object" ? body as Record<string, unknown> : {};
}

function yn(ok: boolean): string {
  return ok ? `${c.green}正常${c.reset}` : `${c.red}异常${c.reset}`;
}

function line(title: string, value: string): string {
  return `  ${c.dim}${title}${c.reset}  ${value}`;
}

function fmtBytes(n: unknown): string {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return "—";
  if (v < 1024) return `${Math.round(v)} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let x = v;
  let i = -1;
  do {
    x /= 1024;
    i += 1;
  } while (x >= 1024 && i < units.length - 1);
  return `${x.toFixed(x >= 10 || i === 0 ? 1 : 2)} ${units[i]}`;
}

function envNum(key: string, fallback: number): number {
  const raw = env[key];
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

async function diagKvdb(): Promise<string[]> {
  const origin = serviceOrigin(env, "record");
  const [ping, stats] = await Promise.all([
    probe(`${origin}/_dleveldb/chord/ping`),
    probe(`${origin}/_dleveldb/stats`),
  ]);
  const body = asRecord(ping.body);
  const st = asRecord(stats.body);
  const ok = ping.reach && ping.status >= 200 && ping.status < 300;
  const brief = [
    `${c.bold}分布式KVDB 排查${c.reset}`,
    line("摘要", `键 ${st.objects ?? "—"} · 盘上 ${fmtBytes(st.bytesOnDisk)} · 副本 ${st.effectiveReplicas ?? "—"}`),
    line("结论", yn(Boolean(ok))),
    line("命名空间", namespace),
  ];
  if (body.ok === false) brief.push(line("细节", "chord/ping 返回 ok=false，记录写入可能卡住"));
  if (!ok) {
    brief.push(`${c.dim}建议：不通时先看 scripts/up.sh / record 日志；通但仍写不进时查副本与命名空间。${c.reset}`);
  }
  if (!wantFull) {
    brief.push(`${c.dim}（完整字段略；需要时：mos-diag kvdb full）${c.reset}`);
    return brief;
  }
  const lines = [
    `${c.bold}分布式KVDB 排查${c.reset}`,
    line("摘要", `键 ${st.objects ?? "—"} · 盘上 ${fmtBytes(st.bytesOnDisk)} · 副本 ${st.effectiveReplicas ?? "—"}`),
    line("连通", ping.reach ? `HTTP ${ping.status} · ${ping.ms}ms` : `不可达 · ${ping.body}`),
    line("结论", yn(Boolean(ok))),
    line("键数量(objects)", stats.reach ? String(st.objects ?? "—") : "统计口不可达"),
    line("已删标记", String(st.deleted ?? "—")),
    line("逻辑字节", fmtBytes(st.bytesLogical)),
    line("盘上字节", fmtBytes(st.bytesOnDisk)),
    line("配置副本/有效/法定", `${st.configuredReplicas ?? "—"} / ${st.effectiveReplicas ?? "—"} / ${st.writeQuorum ?? "—"}`),
    line("vnodes", String(st.vnodeCount ?? "—")),
  ];
  if (body.nodeId != null) lines.push(line("节点", String(body.nodeId)));
  if (body.address != null) lines.push(line("自称地址", String(body.address)));
  if (st.dataDir != null) lines.push(line("数据目录", String(st.dataDir)));
  if (body.ok === false) lines.push(line("细节", "chord/ping 返回 ok=false，记录写入可能卡住"));
  lines.push(line("命名空间", namespace));
  lines.push(`${c.dim}建议：不通时先看 scripts/up.sh / record 日志；通但仍写不进时查副本与命名空间。${c.reset}`);
  return lines;
}

async function diagFs(): Promise<string[]> {
  const port = env.S3DFS_API_PORT ?? "9000";
  const indexPort = env.S3DFS_INDEX_PORT ?? "9800";
  const [healthProbe, health, cluster, indexStats] = await Promise.all([
    probe(`${mosScheme(env)}://127.0.0.1:${port}/_s3dfs/health`),
    s3dfsHealth(env),
    probe(`${mosScheme(env)}://127.0.0.1:${port}/_s3dfs/cluster`),
    probe(`${mosScheme(env)}://${env.S3DFS_INDEX_HOST ?? "127.0.0.1"}:${indexPort}/_dleveldb/stats`),
  ]);
  const body = asRecord(health.body ?? healthProbe.body);
  const cl = asRecord(cluster.body);
  const idx = asRecord(indexStats.body);
  const lost = Number(body.lost ?? 0);
  const lostKeys = Array.isArray(body.lostKeys) ? body.lostKeys.map(String).slice(0, 5) : [];
  const reasons = Array.isArray(body.reasons) ? body.reasons.map(String).slice(0, 5) : [];
  const layout = asRecord(body.layout);
  const nodes = Array.isArray(cl.blockNodes) ? cl.blockNodes : [];
  let freeSum = 0;
  let freeKnown = false;
  const nodeLines: string[] = [];
  for (const raw of nodes.slice(0, 6)) {
    const n = asRecord(raw);
    const free = Number(n.freeBytes);
    if (Number.isFinite(free)) {
      freeSum += free;
      freeKnown = true;
    }
    nodeLines.push(
      `  - ${n.nodeId ?? "?"} · ${n.status ?? "?"} · 剩余 ${fmtBytes(n.freeBytes)} · disk ${n.disk ?? "—"} · block ${n.block ?? "—"}`,
    );
  }
  const brief = [
    `${c.bold}分布式FS 排查${c.reset}`,
    line("摘要", `对象 ${cl.objects ?? "—"} · 逻辑 ${fmtBytes(cl.bytesLogical)} · 盘上 ${fmtBytes(cl.bytesOnDisk)} · 块剩余 ${freeKnown ? fmtBytes(freeSum) : "—"}`),
    line("健康", yn(health.ok)),
    line("丢失对象", lost > 0 ? `${c.red}${lost}${c.reset}` : "0"),
  ];
  if (nodeLines.length) {
    brief.push(`${c.dim}块节点${c.reset}`, ...nodeLines.slice(0, 3));
  }
  if (!health.ok && lost > 0) {
    brief.push(`${c.dim}建议：健康异常且 lost>0 时，需清理或确认 $lost 标记与对象 locator。${c.reset}`);
  } else if (!healthProbe.reach) {
    brief.push(`${c.dim}建议：先确认 s3dfs API 进程与 scripts/up.sh。${c.reset}`);
  }
  if (!wantFull) {
    brief.push(`${c.dim}（完整字段略；需要时：mos-diag fs full）${c.reset}`);
    return brief;
  }
  const lines = [
    `${c.bold}分布式FS 排查${c.reset}`,
    line("摘要", `对象 ${cl.objects ?? "—"} · 逻辑 ${fmtBytes(cl.bytesLogical)} · 盘上 ${fmtBytes(cl.bytesOnDisk)} · 块剩余 ${freeKnown ? fmtBytes(freeSum) : "—"}`),
    line("连通", healthProbe.reach ? `HTTP ${healthProbe.status} · ${healthProbe.ms}ms` : `不可达 · ${healthProbe.body}`),
    line("健康字段 ok", yn(health.ok)),
    line("indexOk", body.indexOk === true ? yn(true) : yn(false)),
    line("对象数", cluster.reach ? String(cl.objects ?? "—") : "—"),
    line("逻辑数据量", fmtBytes(cl.bytesLogical)),
    line("盘上占用", fmtBytes(cl.bytesOnDisk)),
    line("块文件数", String(cl.blockFiles ?? "—")),
    line("块剩余合计", freeKnown ? fmtBytes(freeSum) : "—"),
    line("索引键数", indexStats.reach ? String(idx.objects ?? "—") : "索引统计不可达"),
    line("丢失对象", lost > 0 ? `${c.red}${lost}${c.reset}` : "0"),
    line("存活块", String(body.liveBlocks ?? (Array.isArray(cl.blockNodes) ? cl.blockNodes.length : "—"))),
    line("副本/法定", `${cl.dataReplicas ?? body.dataReplicas ?? "—"} / ${cl.writeQuorum ?? "—"}`),
    line("严格布局", String(body.strict ?? layout.strict ?? "—")),
  ];
  if (nodeLines.length) {
    lines.push("", `${c.dim}块节点${c.reset}`, ...nodeLines);
  }
  if (lostKeys.length) lines.push(line("丢失键样例", lostKeys.join(" · ")));
  if (reasons.length) lines.push(line("布局原因", reasons.join(" · ")));
  if (!health.ok && lost > 0) {
    lines.push(`${c.dim}建议：健康 503 且 lost>0 时，需清理或确认 $lost 标记与对象 locator；控制台总览也会显示未就绪。${c.reset}`);
  } else if (!healthProbe.reach) {
    lines.push(`${c.dim}建议：先确认 s3dfs API 进程与 scripts/up.sh；再查 var/log/s3dfs.log。${c.reset}`);
  }
  return lines;
}

async function diagTasks(): Promise<string[]> {
  const apiPort = env.STARDUST_API_PORT ?? "9740";
  const queuePort = env.STARDUST_QUEUE_PORT ?? "9750";
  const token = env.STARDUST_TOKEN ?? "";
  const concurrency = Math.max(1, Math.min(32, envNum("STARDUST_CONCURRENCY", 1)));
  const quota = Math.max(0, envNum("STARDUST_QUOTA", 0));
  const rate = Math.max(0, envNum("STARDUST_RATE_PER_MIN", 0));
  const retentionSec = Math.max(0, envNum("STARDUST_RETENTION_SEC", 7 * 24 * 3600));
  const memoryMb = Math.max(0, envNum("STARDUST_MEMORY_MB", 0));
  const [api, queue, overview] = await Promise.all([
    probe(`${mosScheme(env)}://127.0.0.1:${apiPort}/health`),
    probe(`${mosScheme(env)}://127.0.0.1:${queuePort}/`),
    probe(`${mosScheme(env)}://127.0.0.1:${apiPort}/v1/overview`, { authorization: `Bearer ${token}` }),
  ]);
  const ov = asRecord(overview.body);
  const workers = asRecord(ov.workers);
  const counts = asRecord(ov.counts);
  const q = asRecord(ov.queue);
  const alive = Number(workers.alive ?? 0);
  type JobRow = {
    id?: string;
    status?: string;
    lastError?: string | null;
    exitCode?: number | null;
    command?: string[] | null;
    shell?: string | null;
    program?: string | { name?: string } | null;
  };
  let jobs: JobRow[] = [];
  let listErr = "";
  try {
    const listed = await listTasks(env, namespace) as { jobs?: JobRow[] };
    jobs = listed.jobs ?? [];
  } catch (err) {
    listErr = err instanceof Error ? err.message : String(err);
  }
  const interesting = jobs.filter((j) => j.status === "failed" || j.status === "cancelled" || j.status === "rejected").slice(0, 5);
  const rawWorkers = await listWorkers(env, AbortSignal.timeout(5000)).catch(() => null);
  const fleet = rawWorkers ? summarizeWorkers(rawWorkers) : null;
  const memberList: Member[] = await readMemberTable(memberStore(env)).then((t) => t.members).catch(() => []);
  const approved = new Map(memberList.flatMap((m) => (m.capacity ? [[m.id, m.capacity] as const] : [])));
  // 心跳里上报的不符（绕过 up.sh 改标签），加上本机探测值和核定值不符（改了 MOS_GPU 或真的加了卡）。
  const drift = rawWorkers ? capacityMismatches(rawWorkers, approved) : [];
  for (const m of memberList) {
    if (m.status === "retired" || !m.capacity || !m.reportedCapacity || sameCapacity(m.capacity, m.reportedCapacity)) continue;
    if (!drift.some((d) => d.id === m.id)) drift.push({ id: m.id, reported: m.reportedCapacity, approved: m.capacity });
  }
  const fleetLines = fleet
    ? [
      line("工人状态", `在线 ${fleet.online}（满载 ${fleet.busy}） · 离线 ${fleet.offline} · 排空 ${fleet.draining}`),
      ...(fleet.skewed.length
        ? [line("时钟偏差", `${c.red}${fleet.skewed.map((w) => `${w.id} ${w.skewMs > 0 ? "快" : "慢"} ${Math.round(Math.abs(w.skewMs) / 1000)} 秒`).join(" · ")}${c.reset}（在线判断不受影响，但请对时）`)]
        : []),
      ...(drift.length
        ? [line("容量不符", `${c.red}${drift.map((d) => `${d.id} 上报 ${capacityText(d.reported)}，核定 ${capacityText(d.approved)}`).join(" · ")}${c.reset}（派发按核定值计；确实加了卡用 mos-member capacity <编号> accept）`)]
        : []),
      ...(fleet.unverified.length
        ? [line("未认证", `${c.red}${fleet.unverified.map((w) => `${w.id}（${w.reason}）`).join(" · ")}${c.reset}（按离线算，不能领取）`)]
        : []),
    ]
    : [line("工人状态", "读不到工人心跳")];
  const brief = [
    `${c.bold}分布式任务 排查${c.reset}`,
    line("摘要", `工人 ${alive}/${workers.total ?? "—"} · 并发上限 ${concurrency} · 配额 ${quota > 0 ? String(quota) : "未设限"} · 速率 ${rate > 0 ? String(rate) : "未设限"}/min`),
    line("节点认证", (api.body as { nodeAuth?: boolean } | null)?.nodeAuth ? "已开启：领取和心跳要带凭证" : `${c.red}未开启${c.reset}：拿到共用令牌就能接入工人（见 mos-member ca）`),
    ...fleetLines,
    line("计数", `排队 ${counts.queued ?? q.depth ?? "—"} · 运行 ${counts.running ?? "—"} · 成功/失败/取消 ${counts.succeeded ?? "—"}/${counts.failed ?? "—"}/${counts.cancelled ?? "—"}`),
  ];
  if (listErr) brief.push(line("列任务", listErr));
  if (interesting.length) {
    brief.push(`${c.dim}异常任务${c.reset}`);
    for (const j of interesting.slice(0, 3)) {
      const what = Array.isArray(j.command) ? j.command.join(" ") : (j.shell || (typeof j.program === "string" ? j.program : j.program?.name) || "—");
      brief.push(`  - ${j.id} · ${j.status} · ${what}`);
    }
  }
  if (!api.reach || !queue.reach) {
    brief.push(`${c.dim}建议：API/队列不通时先 up；有 API 无工人则查 stardust-worker 日志。${c.reset}`);
  }
  if (!wantFull) {
    brief.push(`${c.dim}（完整字段略；需要时：mos-diag tasks full）${c.reset}`);
    return brief;
  }
  const lines = [
    `${c.bold}分布式任务 排查${c.reset}`,
    line("摘要", `工人 ${alive}/${workers.total ?? "—"} · 并发上限 ${concurrency} · 配额 ${quota > 0 ? String(quota) : "未设限"} · 速率 ${rate > 0 ? String(rate) : "未设限"}/min`),
    line("API", api.reach ? `HTTP ${api.status} · ${api.ms}ms` : `不可达 · ${api.body}`),
    line("队列口", queue.reach ? `可连 · ${queue.ms}ms` : `不可达 · ${queue.body}`),
    line("概览口", overview.reach ? `HTTP ${overview.status}` : "不可达"),
    line("工人在岗/登记", `${alive} / ${workers.total ?? "—"}`),
    ...fleetLines,
    line("排队/租约中", `${counts.queued ?? q.depth ?? "—"} / ${q.leased ?? "—"}`),
    line("运行中", String(counts.running ?? "—")),
    line("成功/失败/取消", `${counts.succeeded ?? "—"} / ${counts.failed ?? "—"} / ${counts.cancelled ?? "—"}`),
    line("并发上限(CONCURRENCY)", String(concurrency)),
    line("调用方配额(QUOTA)", quota > 0 ? String(quota) : "未设限(0)"),
    line("速率(/min)", rate > 0 ? String(rate) : "未设限(0)"),
    line("保留期", retentionSec > 0 ? `${Math.round(retentionSec / 3600)} 小时` : "未设"),
    line("默认内存上限", memoryMb > 0 ? `${memoryMb} MiB` : "未设(任务可自带 memoryMaxMb)"),
    line("列表接口上限", "单次最多约 200 条（API limit）"),
  ];
  if (listErr) lines.push(line("列任务", listErr));
  const recent = jobs.slice(0, 5);
  if (interesting.length) {
    lines.push("", `${c.dim}异常任务（最多 5）${c.reset}`);
    for (const j of interesting) {
      const what = Array.isArray(j.command) ? j.command.join(" ") : (j.shell || (typeof j.program === "string" ? j.program : j.program?.name) || "—");
      const err = j.lastError ? ` · 错：${j.lastError}` : "";
      const code = j.exitCode != null ? ` · 退出码 ${j.exitCode}` : "";
      lines.push(`  - ${j.id} · ${j.status} · ${what}${code}${err}`);
    }
  } else {
    lines.push(line("异常任务", "近期列表里未见 failed/cancelled/rejected"));
  }
  if (recent.length) {
    lines.push("", `${c.dim}最近任务（最多 5）${c.reset}`);
    for (const j of recent) {
      lines.push(`  - ${j.id} · ${j.status}`);
    }
  }
  if (!api.reach || !queue.reach) {
    lines.push(`${c.dim}建议：API/队列不通时先 up；有 API 无工人则查 stardust-worker 日志。${c.reset}`);
  }
  return lines;
}

async function diagNeo(): Promise<string[]> {
  const neoBin = resolve(root, "deps/neoagent/neo");
  const cfgLocal = resolve(root, ".neo/config.json5");
  const cfgRepo = resolve(root, "config/config.json5");
  const lines = [
    `${c.bold}Neo Agent 排查${c.reset}`,
    line("本机二进制", existsSync(neoBin) ? "存在" : `${c.red}缺失${c.reset}（先 install）`),
    line("本机配置", existsSync(cfgLocal) ? ".neo/config.json5" : "无，将回退仓库 config"),
    line("仓库模板", existsSync(cfgRepo) ? "config/config.json5" : "缺失"),
    line("对话角色", "admin（控制台值班）"),
  ];
  lines.push(`${c.dim}建议：能聊但不会查现状时，确认 capability_matrix 已同步（scripts/sync-neo-config.ts）。${c.reset}`);
  return lines;
}

/** 审计与统一节点身份：谁在什么时候做了什么，哪些节点在岗。 */
async function diagAudit(): Promise<string[]> {
  const lines = [`${c.bold}统一审计与节点身份${c.reset}`];
  try {
    const keys = await scanRecordKeys(env, namespace, "audit/", 200);
    if (keys.length === 0) {
      lines.push(line("审计", "还没有管理动作记录"));
    } else {
      lines.push(line("审计条数", `${keys.length}（展示最近 5 条）`));
      const recent = await Promise.all(keys.slice(-5).map(async (key) => {
        const raw = await getRecord(env, namespace, key).catch(() => null);
        if (!raw) return null;
        try {
          return { ...(JSON.parse(raw) as AuditEntry), key };
        } catch {
          return null;
        }
      }));
      for (const entry of sortAuditEntries(recent.filter((e): e is AuditEntry => e !== null))) {
        lines.push(`  - ${formatAuditLine(entry)}`);
      }
    }
  } catch (err) {
    lines.push(line("审计", `读取失败：${err instanceof Error ? err.message : String(err)}`));
  }

  try {
    const keys = await scanRecordKeys(env, namespace, "node/", 50);
    if (keys.length === 0) {
      lines.push(line("节点身份", "还没有统一身份记录（旧格式不算）"));
    } else {
      const nodes: NodeIdentity[] = [];
      for (const key of keys) {
        const raw = await getRecord(env, namespace, key).catch(() => null);
        if (!raw) continue;
        try {
          nodes.push(JSON.parse(raw) as NodeIdentity);
        } catch {
          // 跳过旧格式
        }
      }
      const now = Date.now();
      const retired = nodes.filter((node) => isRetired(node, now));
      const active = nodes.filter((node) => !isRetired(node, now));
      lines.push(line("节点身份", `${active.length} 台${retired.length ? ` · 已退役 ${retired.length} 台（一小时以上没心跳：${retired.map((n) => n.nodeId).join("、")}）` : ""}`));
      for (const node of active) {
        const stale = isStale(node, now);
        const gui = node.capabilities.gui.length ? node.capabilities.gui.join("|") : "无";
        const heartbeat = stale ? `${c.red}失联${c.reset}` : "在岗";
        lines.push(`  - ${node.nodeId} ${node.os}/${node.arch} · wasm ${node.capabilities.wasm ? "开" : "关"} · gui ${gui} · ${heartbeat}`);
      }
    }
  } catch (err) {
    lines.push(line("节点身份", `读取失败：${err instanceof Error ? err.message : String(err)}`));
  }
  return lines;
}

const sections: string[] = [];
if (part === "kvdb" || part === "record" || part === "all") sections.push((await diagKvdb()).join("\n"));
if (part === "fs" || part === "s3dfs" || part === "all") sections.push((await diagFs()).join("\n"));
if (part === "tasks" || part === "task" || part === "all") sections.push((await diagTasks()).join("\n"));
if (part === "audit" || part === "all") sections.push((await diagAudit()).join("\n"));
if (part === "neo" || part === "all") sections.push((await diagNeo()).join("\n"));

if (!sections.length) {
  console.log("用法：mos-diag.ts [all|kvdb|fs|tasks|audit|neo] [full]");
  process.exit(2);
}

console.log(sections.join("\n\n"));
