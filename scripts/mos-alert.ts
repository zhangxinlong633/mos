/**
 * 值班告警巡检：记录库、存储、任务 API、工人掉线/时钟/认证、排队积压、本机证书有效期。
 * 每次运行和 var/alert-state.json 里上一次的状态比：新出现的发“告警”，消失的发“恢复”，
 * 持续的按 MOS_ALERT_REPEAT_MIN（默认 60 分钟）再提醒，不每分钟重复发送。
 * 配了 MOS_ALERT_WEBHOOK 就 POST 出去；定时由 scripts/systemd/mos-alert.timer 每分钟跑一次。
 * 用法：bun scripts/mos-alert.ts [--dry-run]
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { listWorkers, openClient, s3dfsHealth, serviceOrigin } from "../src/client.ts";
import { certDaysLeft, diffAlerts, evaluateAlerts, hostResourceStats, type AlertState } from "../src/alert-state.ts";
import { localNodeId } from "../src/node-identity.ts";
import { mosFetch } from "../src/tls-fetch.ts";
import { summarizeWorkers } from "../src/worker-health.ts";

const root = import.meta.dir + "/..";
const { env } = await openClient(root);
const dryRun = process.argv.includes("--dry-run");
const token = env.STARDUST_TOKEN ?? "";
const statePath = path.join(root, "var/alert-state.json");
const repeatMs = Math.max(0, Number(env.MOS_ALERT_REPEAT_MIN ?? "60")) * 60_000;
const queueLimit = Number(env.MOS_ALERT_QUEUE_MAX ?? "500") || 0;
let node = "unknown";
try {
  node = localNodeId(env);
} catch {
  // 编号不合法时照样报警
}

const probe = (url: string, headers?: Record<string, string>) =>
  mosFetch(env, url, { headers, signal: AbortSignal.timeout(3000) }).then((r) => r.ok).catch(() => false);

const [recordOk, disk, stardustOk, workers, overview] = await Promise.all([
  probe(`${serviceOrigin(env, "record")}/_dleveldb/chord/ping`),
  s3dfsHealth(env),
  probe(`${serviceOrigin(env, "stardust")}/health`),
  listWorkers(env).catch(() => []),
  mosFetch(env, `${serviceOrigin(env, "stardust")}/v1/overview`, {
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
    signal: AbortSignal.timeout(3000),
  }).then(async (r) => (r.ok ? (await r.json()) as { counts?: Record<string, number> } : null)).catch(() => null),
]);
const summary = summarizeWorkers(workers);
const diskBody = (disk.body && typeof disk.body === "object" ? disk.body : {}) as { lost?: number };

const hostStats = hostResourceStats(root);
const current = evaluateAlerts({
  recordOk,
  storageOk: disk.ok,
  storageLost: Number(diskBody.lost ?? 0),
  stardustOk,
  offlineWorkers: workers.filter((w) => w.stale && !w.drain).map((w) => w.id),
  skewedWorkers: summary.skewed,
  unverifiedWorkers: summary.unverified,
  queued: overview?.counts?.queued,
  queueLimit,
  tlsDaysLeft: env.MOS_TLS === "1" ? certDaysLeft(env.MOS_TLS_CERT) : undefined,
  memUsedPct: hostStats.memUsedPct,
  diskFreePct: hostStats.diskFreePct,
});

let prev: AlertState = {};
try {
  prev = JSON.parse(await readFile(statePath, "utf8")) as AlertState;
} catch {
  prev = {};
}
const now = Date.now();
const diff = diffAlerts(prev, current, now, repeatMs);

const lines = [
  ...diff.fire.map((a) => `[告警] ${a.text}`),
  ...diff.remind.map((a) => `[仍未恢复] ${a.text}（自 ${new Date(diff.next[a.key]!.since).toISOString()}）`),
  ...diff.resolve.map((r) => `[恢复] ${r.text}`),
];
if (!lines.length) {
  if (dryRun || process.stdout.isTTY) {
    console.log(current.length ? `持续中 ${current.length} 条，未到提醒间隔。` : "没有告警。");
  }
} else {
  console.log(`[${new Date(now).toISOString()}] ${lines.join(" | ")}`);
}

const hook = env.MOS_ALERT_WEBHOOK?.trim();
let sent = true;
if (hook && lines.length && !dryRun) {
  sent = await fetch(hook, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      node,
      text: `[Mos ${node}] ${lines.join("；")}`,
      fire: diff.fire,
      remind: diff.remind,
      resolve: diff.resolve,
      active: current,
      at: new Date(now).toISOString(),
    }),
    signal: AbortSignal.timeout(5000),
  }).then((r) => r.ok).catch(() => false);
  if (!sent) console.error("webhook 发送失败，下次巡检重发");
}

// 发送失败时不推进状态，下次巡检把这批当作新告警/恢复再发。
if (sent && !dryRun) {
  await mkdir(path.dirname(statePath), { recursive: true });
  const tmp = `${statePath}.tmp`;
  await writeFile(tmp, JSON.stringify(diff.next, null, 2));
  await rename(tmp, statePath);
}
if (!sent) process.exit(1);
