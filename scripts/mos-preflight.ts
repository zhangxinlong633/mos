/**
 * 上线前门禁预检命令行。
 * 用法：bun scripts/mos-preflight.ts [--prod] [--json]
 */
import { listWorkers, openClient, s3dfsHealth, serviceOrigin } from "../src/client.ts";
import { certDaysLeft } from "../src/alert-state.ts";
import { memberStore } from "../src/member-store.ts";
import { pullMemberTable } from "../src/membership.ts";
import { evaluatePreflight } from "../src/preflight.ts";
import { nodeFromWorker } from "../src/task-placement.ts";
import { mosFetch } from "../src/tls-fetch.ts";

const root = import.meta.dir + "/..";
const { env } = await openClient(root);
const prod = process.argv.includes("--prod");
const asJson = process.argv.includes("--json");
const token = env.STARDUST_TOKEN ?? "";

const recordOk = await mosFetch(env, `${serviceOrigin(env, "record")}/_dleveldb/chord/ping`, {
  signal: AbortSignal.timeout(2000),
}).then((r) => r.ok).catch(() => false);

const disk = await s3dfsHealth(env);
const diskBody = (disk.body && typeof disk.body === "object" ? disk.body : {}) as { lost?: number };

const stardustOk = await mosFetch(env, `${serviceOrigin(env, "stardust")}/health`, {
  headers: token ? { authorization: `Bearer ${token}` } : undefined,
  signal: AbortSignal.timeout(2000),
}).then((r) => r.ok).catch(() => false);

const workers = await listWorkers(env).catch(() => []);
const aliveMos = workers.filter((w) => nodeFromWorker(w) !== null);
const maxSkewMs = workers.reduce((max, w) => Math.max(max, Math.abs(w.skewMs ?? 0)), 0);

const members = await pullMemberTable(memberStore(env), null).catch(() => null);
const activeMembers = (members?.members ?? []).filter((m) => m.status === "active").length;

const report = evaluatePreflight({
  mode: prod ? "prod" : "local",
  env,
  recordOk,
  s3dfsOk: disk.ok,
  s3dfsLost: diskBody.lost ?? 0,
  stardustOk,
  aliveWorkers: aliveMos.length,
  maxSkewMs,
  memberCount: activeMembers,
  tlsDaysLeft: env.MOS_TLS === "1" ? certDaysLeft(env.MOS_TLS_CERT) : undefined,
});

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const tag = { ok: "OK  ", warn: "WARN", blocker: "FAIL" } as const;
  console.log(`上线门禁预检（模式：${report.mode}）  ${report.ready ? "通过" : "未通过"}  阻塞 ${report.blockers} / 警告 ${report.warnings}`);
  for (const item of report.items) {
    console.log(`  [${tag[item.level]}] ${item.title}：${item.detail}`);
  }
}

if (!report.ready) process.exit(1);
