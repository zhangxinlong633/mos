// Mos 控制台 API 网关（Bun）：聚合四分部，避免浏览器直连 CORS。UI 在 apps/web（Next）。
import { hostname, loadavg, networkInterfaces } from "node:os";
import { timingSafeEqual } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import {
  cancelTask,
  deleteCron,
  deleteFile,
  deleteRecord,
  getFile,
  getFileBytes,
  getRecord,
  getTask,
  getTaskLog,
  getTaskResult,
  listCrons,
  listFiles,
  listTasks,
  openClient,
  putCron,
  putFile,
  putRecord,
  s3dfsHealth,
  scanRecordKeys,
  serviceOrigin,
  submitTask,
} from "../src/client.ts";
import { submitGuiLocal } from "../src/gui/submit.ts";
import { wantGui, type Node, type Program } from "../src/place.ts";
import { handleWorkbench } from "./neo-workbench-api.ts";
import { AuditEntry, formatAuditLine, sortAuditEntries } from "../src/audit.ts";
import { localNodeId, type NodeIdentity } from "../src/node-identity.ts";
import { cargoLine, taskStateLine } from "../src/status-view.ts";
import { buildTaskRecord, inferState, isVerified, jobOutputKeys, type FileRef, type TaskRecord } from "../src/task-record.ts";
import { foldStardustStatus, type MosTaskState } from "../src/task-state.ts";
import { gatewayAllowed } from "../src/gateway-auth.ts";
import { parseBatchJobs } from "../src/submit-batch.ts";
import { createOperator, type OperateRequest } from "../src/operator.ts";
import { authzEnabled, checkNamespace, checkSubject, dropGrant, GrantDenied, listGrants, parseRole, readGrant, requireGrant, writeGrant, type GrantRole } from "../src/grant.ts";
import { changePassword, clearSessionCookieHeader, deleteUser, isSecureRequest, listUsers, loginEnabled, putUser, readSession, readUser, revokeUserSessions, sessionCookieHeader, sessionFromRequest, signSession, verifyActiveSession, verifyPassword } from "../src/login.ts";
import { createLoginLimiter } from "../src/login-limit.ts";
import { renderMetrics } from "../src/metrics.ts";
import { certDaysLeft, hostResourceStats } from "../src/alert-state.ts";
import { summarizeWorkers } from "../src/worker-health.ts";
import { createBackup, listBackups, pruneBackups, verifyBackup } from "../src/backup.ts";
import { systemNamespace } from "../src/namespace.ts";
import { readQuota, writeQuota, type Quota } from "../src/quota.ts";
import { namespaceUsage } from "../src/usage.ts";
import { evaluatePreflight } from "../src/preflight.ts";
import { memberStore } from "../src/member-store.ts";
import { pullMemberTable } from "../src/membership.ts";
import { nodeFromWorker } from "../src/task-placement.ts";
import {
  createKvServiceStoreDeps,
  isValidAlertLevel,
  listRtReleases,
  listServiceInstances,
  listServiceSpecs,
  readAlertState,
  reconcileAndPersistServices,
  removeServiceSpec,
  starshipServicePresets,
  startServiceReconciler,
  transitionAlertLevel,
  upsertServiceSpec,
  verifyAndRecordRtRelease,
} from "../src/service-store.ts";
import type { ServiceSpec } from "../src/service-reconcile.ts";
import {
  cleanModelName,
  ModelProcessManager,
  type ModelDeploymentSpec,
  type ModelEngine,
  type ModelSourceKind,
} from "../src/model-serving.ts";
import {
  createHybridModelKv,
  createModelApiKey,
  createModelApiKeyAuthorizer,
  deleteModelSpec,
  listModelApiKeys,
  listModelSpecs,
  revokeModelApiKey,
  saveModelSpec,
} from "../src/model-store.ts";
import {
  cleanRuntimeServiceName,
  ReplicaRuntime,
  type ReplicaServiceSpec,
} from "../src/replica-runtime.ts";
import {
  deleteRuntimeSpec,
  listRuntimeSpecs,
  saveRuntimeSpec,
} from "../src/replica-store.ts";
import { DistributedRuntimeCoordinator } from "../src/distributed-runtime.ts";
import {
  neoApproveAction,
  neoApproveList,
  neoAuditVerify,
  neoDoctor,
  neoGoalList,
  neoGoalStatus,
  neoTelemetryJson,
  neoTelemetryProm,
} from "../src/neo-bridge.ts";
import { healthPlan } from "../src/health-plan.ts";
import { searchTaskLogs } from "../src/logs.ts";
import { capacityOverview } from "../src/capacity.ts";
import { listWorkers } from "../src/client.ts";
import { createGatewayLimiter, gatewayCaller } from "../src/gateway-limit.ts";
import { mosFetch, mosScheme, mosTls } from "../src/tls-fetch.ts";
import { applySecurityHeaders, corsOrigin, proxyTargetAllowed } from "../src/gateway-proxy.ts";

const root = path.resolve(process.env.MOS_ROOT ?? path.join(import.meta.dir, ".."));
const port = Number(process.env.CLIENT_PORT ?? "9780");
const webPort = Number(process.env.WEB_PORT ?? "3000");
const { env, namespace } = await openClient(root);
if (env.MOS_TLS === "1") {
  process.env.MOS_TLS = "1";
  process.env.MOS_TLS_CERT = env.MOS_TLS_CERT;
  process.env.MOS_TLS_KEY = env.MOS_TLS_KEY;
  process.env.MOS_TLS_CA = env.MOS_TLS_CA;
}
const neoBin = path.join(root, "deps/neoagent/neo");
// MOS_NEO_CONFIG 可指向另一份配置（换模型、切 profile、验证），不必改带密钥的 .neo。
const neoConfig = process.env.MOS_NEO_CONFIG?.trim()
  ? path.resolve(root, process.env.MOS_NEO_CONFIG.trim())
  : (await Bun.file(path.join(root, ".neo/config.json5")).exists())
    ? path.join(root, ".neo/config.json5")
    : path.join(root, "config/config.json5");
const recentUploads: { bucket: string; key: string; bytes: number; at: string; mime?: string; name?: string }[] = [];
const gatewayStartedAt = Date.now();
const gatewayToken = env.MOS_GATEWAY_TOKEN?.trim() ?? "";
const operator = createOperator({
  root,
  env,
  namespace,
  actor: process.env.MOS_ACTOR || "console",
  caller: env.MOS_CALLER || process.env.MOS_CALLER || process.env.MOS_ACTOR || "console",
});
const limiter = createGatewayLimiter({
  ratePerSec: Number(env.MOS_GATEWAY_RATE ?? "200") || 200,
  burst: Number(env.MOS_GATEWAY_BURST ?? "1000") || 1000,
  maxInflight: Number(env.MOS_GATEWAY_MAX_INFLIGHT ?? "2000") || 2000,
});
const loginLimiter = createLoginLimiter({
  maxAttempts: Number(env.MOS_LOGIN_MAX_ATTEMPTS ?? "5") || 5,
  windowMs: (Number(env.MOS_LOGIN_WINDOW_SEC ?? "300") || 300) * 1000,
  lockMs: (Number(env.MOS_LOGIN_LOCK_SEC ?? "600") || 600) * 1000,
});

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
    },
  });
}

function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.internal || item.family !== "IPv4") continue;
      out.push(item.address);
    }
  }
  return out;
}

async function probe(url: string, headers?: Record<string, string>): Promise<{ reach: boolean; ok: boolean; ms: number }> {
  const t0 = Date.now();
  try {
    const res = await mosFetch(env, url, { headers, signal: AbortSignal.timeout(2000) });
    return { reach: true, ok: res.ok, ms: Date.now() - t0 };
  } catch {
    return { reach: false, ok: false, ms: Date.now() - t0 };
  }
}

/** 把本机入口改成经本网关的代理，手机才能打开。 */
function publicUi(ui: { kind?: string; url?: string; note?: string } | undefined, reqHost: string) {
  if (!ui) return undefined;
  if (!ui.url) return ui;
  try {
    const u = new URL(ui.url);
    if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost") return ui;
    const host = reqHost.split(":")[0] || "127.0.0.1";
    return {
      ...ui,
      url: `http://${host}:${port}/proxy/http/${u.port}${u.pathname}${u.search}`,
      note: [ui.note, "入口经驾驶台网关转发本机页"].filter(Boolean).join(" · "),
    };
  } catch {
    return ui;
  }
}

async function programPathFor(name: string | undefined): Promise<string | null> {
  if (!name) return null;
  const candidate = path.join(root, "programs", `${name}.json`);
  if (await Bun.file(candidate).exists()) return `programs/${name}.json`;
  return null;
}

function fileNs(bucket: string): string {
  return bucket === "stardust" ? "" : namespace;
}

function hasPayload(body: string | null): boolean {
  return body !== null && body.length > 0;
}

type CargoSummary = {
  record: boolean;
  result: boolean;
  files: number;
  filesOk: number;
  phrase: string;
};

const CARGO_CACHE_TTL_MS = 30_000;
const CARGO_CACHE_MAX = 500;
const cargoCache = new Map<string, { at: number; value: CargoSummary }>();

async function cargoOf(rec: TaskRecord | null): Promise<CargoSummary> {
  if (!rec) {
    return { record: false, result: false, files: 0, filesOk: 0, phrase: cargoLine({ record: false, result: false, files: 0, filesOk: 0 }) };
  }
  const cacheable = Boolean(rec.id && isVerified(rec) && inferState(rec) === "succeeded");
  const now = Date.now();
  if (cacheable) {
    const hit = cargoCache.get(rec.id);
    if (hit && now - hit.at < CARGO_CACHE_TTL_MS) return hit.value;
  }
  const fileRefs = Array.isArray(rec.files) ? rec.files : [];
  const resultP = (async () => {
    if (!rec.outputs?.bucket || !rec.outputs.result) return false;
    if (rec.outputs.result.startsWith("gui/")) return true;
    const body = await getFile(env, fileNs(rec.outputs.bucket), rec.outputs.bucket, rec.outputs.result);
    return hasPayload(body);
  })();
  const filesP = Promise.all(fileRefs.map(async (ref) => {
    const body = await getFile(env, fileNs(ref.bucket), ref.bucket, ref.key);
    return hasPayload(body);
  }));
  const [resultOk, fileFlags] = await Promise.all([resultP, filesP]);
  const filesOk = fileFlags.filter(Boolean).length;
  const phrase = cargoLine({
    record: true,
    result: resultOk,
    files: fileRefs.length,
    filesOk,
  });
  const value: CargoSummary = {
    record: true,
    result: resultOk,
    files: fileRefs.length,
    filesOk,
    phrase,
  };
  if (cacheable && resultOk && filesOk === fileRefs.length) {
    if (cargoCache.size >= CARGO_CACHE_MAX) {
      const oldest = cargoCache.keys().next().value;
      if (oldest) cargoCache.delete(oldest);
    }
    cargoCache.set(rec.id, { at: now, value });
  }
  return value;
}

async function readTaskRecord(id: string): Promise<TaskRecord | null> {
  const raw = await getRecord(env, namespace, `task/${id}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as TaskRecord;
  } catch {
    return null;
  }
}

async function buildStorage(prefetched?: {
  record?: Awaited<ReturnType<typeof probe>>;
  disk?: Awaited<ReturnType<typeof s3dfsHealth>>;
}) {
  const [record, disk, taskKeys] = await Promise.all([
    prefetched?.record ?? probe(`${serviceOrigin(env, "record")}/_dleveldb/chord/ping`),
    prefetched?.disk ?? s3dfsHealth(env),
    scanRecordKeys(env, namespace, "task/", 200).catch(() => [] as string[]),
  ]);
  const body = (disk.body && typeof disk.body === "object") ? disk.body as Record<string, unknown> : {};
  const lost = Number(body.lost ?? 0);
  const liveBlocks = Number(body.liveBlocks ?? 0);
  const dataReplicas = Number(body.dataReplicas ?? 0);
  const taskRecords = taskKeys.length;
  return {
    namespace,
    record: {
      ok: record.ok,
      title: "分布式KVDB",
      note: record.ok ? `命名空间 ${namespace} 可读` : "记录库未就绪",
      taskRecords,
    },
    files: {
      ok: disk.ok,
      title: "分布式FS",
      note: disk.ok
        ? `副本 ${dataReplicas || 1} · 存活块 ${liveBlocks || 1}`
        : (lost > 0 ? `丢失对象 ${lost}` : "文件业务未就绪"),
      lost,
      liveBlocks,
      dataReplicas,
    },
  };
}

async function taskSummaryCounts(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {
    total: 0,
    queued: 0,
    running: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    rejected: 0,
    other: 0,
  };
  try {
    const listed = await listTasks(env, namespace) as { jobs?: { status?: string }[] };
    for (const job of listed.jobs ?? []) {
      counts.total += 1;
      const st = job.status || "";
      if (st === "queued") counts.queued += 1;
      else if (st === "running") counts.running += 1;
      else if (st === "succeeded") counts.succeeded += 1;
      else if (st === "failed") counts.failed += 1;
      else if (st === "cancelled") counts.cancelled += 1;
      else if (st === "rejected") counts.rejected += 1;
      else counts.other += 1;
    }
  } catch {
    // 可选
  }
  return counts;
}

const STATUS_TTL_MS = 2_000;
let statusCache: { value: Awaited<ReturnType<typeof buildStatusFresh>>; at: number } | null = null;
let statusFlight: Promise<Awaited<ReturnType<typeof buildStatusFresh>>> | null = null;

async function buildStatus() {
  const now = Date.now();
  if (statusCache && now - statusCache.at < STATUS_TTL_MS) {
    return statusCache.value;
  }
  if (statusFlight) return statusFlight;
  statusFlight = buildStatusFresh().then((value) => {
    statusCache = { value, at: Date.now() };
    return value;
  }).finally(() => {
    statusFlight = null;
  });
  return statusFlight;
}

async function buildStatusFresh() {
  const token = env.STARDUST_TOKEN ?? "";
  const taskOrigin = serviceOrigin(env, "stardust");
  const [record, disk, task, queue, diskProbe] = await Promise.all([
    probe(`${serviceOrigin(env, "record")}/_dleveldb/chord/ping`),
    s3dfsHealth(env),
    probe(`${taskOrigin}/health`),
    probe(`${mosScheme(env)}://127.0.0.1:${env.STARDUST_QUEUE_PORT ?? "9750"}/`),
    probe(`${serviceOrigin(env, "s3dfs")}/_s3dfs/health`),
  ]);
  const taskReady = task.ok && queue.reach;

  const overviewP = taskReady
    ? mosFetch(env, `${taskOrigin}/v1/overview`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3000),
    }).then(async (res) => {
      if (!res.ok) return null;
      return await res.json() as {
        workers?: { alive?: number };
        counts?: Record<string, number>;
      };
    }).catch(() => null)
    : Promise.resolve(null);

  const [overview, taskCounts, storage] = await Promise.all([
    overviewP,
    taskSummaryCounts(),
    buildStorage({ record, disk }),
  ]);

  let alive = 0;
  let queued = 0;
  let running = 0;
  let succeeded = 0;
  let failed = 0;
  if (overview) {
    alive = Number(overview.workers?.alive ?? 0);
    queued = Number(overview.counts?.queued ?? 0);
    running = Number(overview.counts?.running ?? 0);
    succeeded = Number(overview.counts?.succeeded ?? 0);
    failed = Number(overview.counts?.failed ?? 0);
  }

  const planes = [
    { ok: record.ok, title: "分布式KVDB", ms: record.ms },
    { ok: disk.ok, title: "分布式FS", ms: diskProbe.ms },
    { ok: taskReady, title: "分布式任务", ms: task.ms },
    { ok: true, title: "Neo Agent", ms: 0 },
  ];
  const ready = planes.filter((p) => p.ok).length;
  const lead = ready === planes.length
    ? `值班正常。命名空间 ${namespace} 可承接提交。`
    : `值班不完整。${planes.length - ready} 项未就绪。命名空间 ${namespace}。`;

  const now = Date.now();
  let avg: number[] = [];
  try {
    avg = loadavg();
  } catch {
    avg = [];
  }

  return {
    namespace,
    lead,
    planes,
    ready,
    planeCount: planes.length,
    host: hostname(),
    startedAt: new Date(gatewayStartedAt).toISOString(),
    uptimeSec: Math.max(0, Math.floor((now - gatewayStartedAt) / 1000)),
    now: new Date(now).toISOString(),
    load: avg.length ? { "1m": avg[0], "5m": avg[1], "15m": avg[2] } : null,
    runtime: taskReady
      ? { alive, queued, running, succeeded, failed }
      : null,
    tasks: taskCounts,
    uploads: {
      recent: recentUploads.length,
      bytes: recentUploads.reduce((n, u) => n + (u.bytes || 0), 0),
    },
    storage,
  };
}

type JobRow = {
  id?: string;
  status?: string;
  program?: string | { name?: string } | null;
  shell?: string | null;
  command?: string[] | null;
  attempt?: number;
  maxAttempts?: number;
  exitCode?: number | null;
  lastError?: string | null;
  createdAt?: string;
  updatedAt?: string;
  logKey?: string;
  resultKey?: string;
  timeoutSec?: number;
};

type RuntimeView = {
  status?: string;
  phrase?: string;
  live?: boolean;
  attempt?: number;
  maxAttempts?: number;
  exitCode?: number | null;
  lastError?: string | null;
  command?: string;
  createdAt?: string;
  updatedAt?: string;
  timeoutSec?: number;
};

type TaskView = {
  id: string;
  status?: string;
  program?: string;
  programPath?: string | null;
  ui?: { kind?: string; url?: string; note?: string };
  cargo?: Awaited<ReturnType<typeof cargoOf>>;
  source?: "stardust" | "record";
  canRerun?: boolean;
  canViewResult?: boolean;
  inputs?: FileRef[];
  files?: FileRef[];
  outputs?: TaskRecord["outputs"];
  node?: string;
  waiting?: boolean;
  runtime?: RuntimeView;
  /** MOS 统一状态。UI 与值班只认这个，不直接认 stardust 的 succeeded。 */
  state?: MosTaskState;
  statePhrase?: string;
  /** 结果与业务文件都已核实；false 时不显示成已完成。 */
  verified?: boolean;
  verifyReasons?: string[];
  durationMs?: number;
  stages?: TaskRecord["stages"];
  traceId?: string;
};

function runtimePhrase(status: string | undefined): string {
  if (status === "queued") return "等候中";
  if (status === "running") return "运行中";
  if (status === "succeeded") return "已完成";
  if (status === "failed") return "失败";
  if (status === "cancelled") return "已取消";
  if (status === "rejected") return "被拒绝";
  return status || "状态不明";
}

function runtimeFromJob(job: JobRow | null | undefined, fallbackStatus?: string): RuntimeView {
  const status = job?.status ?? fallbackStatus;
  const command = Array.isArray(job?.command) && job.command.length
    ? job.command.join(" ")
    : (typeof job?.shell === "string" && job.shell ? job.shell : undefined);
  return {
    status,
    phrase: runtimePhrase(status),
    live: status === "queued" || status === "running",
    attempt: job?.attempt,
    maxAttempts: job?.maxAttempts,
    exitCode: job?.exitCode ?? null,
    lastError: job?.lastError ?? null,
    command,
    createdAt: job?.createdAt,
    updatedAt: job?.updatedAt,
    timeoutSec: job?.timeoutSec,
  };
}

async function enrichTask(
  id: string,
  base: Partial<TaskView> & { job?: JobRow | null },
  reqHost: string,
): Promise<TaskView> {
  const rec = await readTaskRecord(id);
  const program = rec?.program || base.program;
  const programPath = await programPathFor(program);
  const rawStatus = base.status ?? base.job?.status ?? (rec?.waiting ? "queued" : rec ? "succeeded" : undefined);
  // 记录里的统一状态优先；记录没有时按 stardust 折叠，succeeded 只到 verifying。
  const state: MosTaskState = rec
    ? inferState(rec)
    : foldStardustStatus(rawStatus);
  const verified = rec ? isVerified(rec) : false;
  const cargo = await cargoOf(rec);
  const canViewResult = Boolean(
    !id.startsWith("gui_")
    && (cargo.result || Boolean(base.job)),
  );
  return {
    id,
    status: rawStatus,
    state,
    statePhrase: taskStateLine({
      state,
      verified,
      ...(rec?.verifyReasons ? { verifyReasons: rec.verifyReasons } : {}),
    }),
    verified,
    ...(rec?.verifyReasons?.length ? { verifyReasons: rec.verifyReasons } : {}),
    ...(rec?.durationMs !== undefined ? { durationMs: rec.durationMs } : {}),
    ...(rec?.stages ? { stages: rec.stages } : {}),
    ...(rec?.traceId ? { traceId: rec.traceId } : {}),
    program,
    programPath,
    ui: publicUi(rec?.ui ?? base.ui, reqHost),
    cargo,
    source: base.source ?? (rec ? "record" : "stardust"),
    canRerun: Boolean(programPath),
    canViewResult,
    inputs: rec?.inputs,
    files: rec?.files,
    outputs: rec?.outputs,
    node: rec?.node,
    waiting: rec?.waiting,
    runtime: runtimeFromJob(base.job, rawStatus),
  };
}

const TASKS_TTL_MS = 3_000;
const tasksCache = new Map<string, { value: Awaited<ReturnType<typeof buildTasksFresh>>; at: number }>();
const tasksFlight = new Map<string, Promise<Awaited<ReturnType<typeof buildTasksFresh>>>>();

function invalidateTasksCache() {
  tasksCache.clear();
  statusCache = null;
}

async function buildTasks(reqHost: string) {
  const now = Date.now();
  const hit = tasksCache.get(reqHost);
  if (hit && now - hit.at < TASKS_TTL_MS) return hit.value;
  const inflight = tasksFlight.get(reqHost);
  if (inflight) return inflight;
  const p = buildTasksFresh(reqHost).then((value) => {
    if (tasksCache.size > 16) tasksCache.clear();
    tasksCache.set(reqHost, { value, at: Date.now() });
    return value;
  }).finally(() => {
    tasksFlight.delete(reqHost);
  });
  tasksFlight.set(reqHost, p);
  return p;
}

async function buildTasksFresh(reqHost: string) {
  const listed = await listTasks(env, namespace) as { jobs?: JobRow[] };
  const jobs = listed.jobs ?? [];
  const byId = new Map<string, TaskView>();

  const stardustViews = await Promise.all(jobs.slice(0, 40).map(async (job) => {
    const id = job.id ?? "";
    if (!id) return null;
    const program = typeof job.program === "string"
      ? job.program
      : job.program && typeof job.program === "object"
        ? (job.program.name ?? "")
        : "";
    return await enrichTask(id, {
      status: job.status,
      program: program || undefined,
      source: "stardust",
      job,
    }, reqHost);
  }));
  for (const view of stardustViews) {
    if (view?.id) byId.set(view.id, view);
  }

  try {
    const keys = await scanRecordKeys(env, namespace, "task/", 60);
    const extras = await Promise.all(keys.map(async (key) => {
      const id = key.startsWith("task/") ? key.slice("task/".length) : key;
      if (!id || byId.has(id)) return null;
      return await enrichTask(id, { source: "record" }, reqHost);
    }));
    for (const view of extras) {
      if (view?.id) byId.set(view.id, view);
    }
  } catch {
    // 扫记录失败时仍返回 stardust 列表
  }

  return { jobs: [...byId.values()].slice(0, 40), namespace };
}

const writeAudit = operator.audit;

const AUDIT_TTL_MS = 2_000;
const auditCache = new Map<number, { value: Awaited<ReturnType<typeof buildAuditFresh>>; at: number }>();
const auditFlight = new Map<number, Promise<Awaited<ReturnType<typeof buildAuditFresh>>>>();

async function buildAudit(limit = 50) {
  const want = Math.max(1, Math.min(200, limit));
  const now = Date.now();
  const hit = auditCache.get(want);
  if (hit && now - hit.at < AUDIT_TTL_MS) return hit.value;
  const inflight = auditFlight.get(want);
  if (inflight) return inflight;
  const p = buildAuditFresh(want).then((value) => {
    if (auditCache.size > 16) auditCache.clear();
    auditCache.set(want, { value, at: Date.now() });
    return value;
  }).finally(() => {
    auditFlight.delete(want);
  });
  auditFlight.set(want, p);
  return p;
}

async function buildAuditFresh(want: number) {
  // 键按时间升序，先多扫一些再取尾部的最近若干条，并发读取避免 50 次串行 RTT。
  const keys = await scanRecordKeys(env, namespace, "audit/", 200).catch(() => [] as string[]);
  const slice = keys.slice(-want);
  const rows = await Promise.all(slice.map(async (key) => {
    const raw = await getRecord(env, namespace, key).catch(() => null);
    if (!raw) return null;
    try {
      return { ...(JSON.parse(raw) as AuditEntry), key };
    } catch {
      return null;
    }
  }));
  const entries = rows.filter((r): r is AuditEntry & { key: string } => r !== null);
  const sorted = sortAuditEntries(entries);
  return {
    namespace,
    total: keys.length,
    entries: sorted,
    lines: sorted.map(formatAuditLine),
  };
}

async function buildNodes() {
  const keys = await scanRecordKeys(env, namespace, "node/", 50).catch(() => [] as string[]);
  const rows = await Promise.all(keys.map(async (key) => {
    const raw = await getRecord(env, namespace, key).catch(() => null);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as NodeIdentity;
    } catch {
      return null;
    }
  }));
  const nodes = rows.filter((n): n is NodeIdentity => n !== null);
  return { namespace, nodes };
}

async function submitProgram(
  programPath: string,
  opts?: { idempotencyKey?: string; inputs?: FileRef[]; files?: FileRef[]; wait?: boolean; caller?: string },
): Promise<{ ok: boolean; status: number; body: unknown }> {
  const abs = path.resolve(root, programPath);
  if (!(await Bun.file(abs).exists())) {
    return { ok: false, status: 404, body: { error: `没有程序清单 ${programPath}` } };
  }
  const program = (await Bun.file(abs).json()) as Program;
  if (wantGui(program)) {
    const health = await s3dfsHealth(env);
    if (!health.ok) {
      return { ok: false, status: 503, body: { error: "分布式FS未就绪。依赖文件留下的提交和交接暂时不能做。" } };
    }
    try {
      const result = await submitGuiLocal({
        root,
        env,
        namespace,
        program,
        programPath,
        inputs: opts?.inputs,
        files: opts?.files,
        idempotencyKey: opts?.idempotencyKey,
        ensurePortal: true,
        uiHoldSec: Number(process.env.CLIENT_UI_HOLD_SEC ?? "300"),
        awaitUiHold: false,
      });
      return { ok: true, status: 200, body: result };
    } catch (err) {
      await writeAudit({
        action: "task.submit",
        target: `program/${program.name}`,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return { ok: false, status: 502, body: { error: err instanceof Error ? err.message : String(err) } };
    }
  }

  return callOperate({
    op: "submit",
    program: programPath,
    idempotencyKey: opts?.idempotencyKey,
    inputs: opts?.inputs,
    files: opts?.files,
    ...(opts?.wait ? { wait: true } : {}),
  }, opts?.caller);
}

async function callOperate(payload: OperateRequest, caller?: string): Promise<{ ok: boolean; status: number; body: unknown }> {
  let text: string;
  try {
    text = (await operator.run(payload, caller ? { caller } : undefined)).trim();
  } catch (err) {
    const status = err instanceof GrantDenied ? 403 : 502;
    return { ok: false, status, body: { error: err instanceof Error ? err.message : String(err) } };
  }
  try {
    return { ok: true, status: 200, body: JSON.parse(text) };
  } catch {
    return { ok: true, status: 200, body: { message: text } };
  }
}

function requestCaller(req: Request): string {
  const named = req.headers.get("x-mos-caller")?.trim();
  if (named) return named.slice(0, 64);
  return (env.MOS_CALLER || process.env.MOS_CALLER || process.env.MOS_ACTOR || "console").trim();
}

/** 跨域头按 MOS_CORS_ORIGINS 与是否加固决定，并附加基础安全头。 */
function withCors(req: Request, res: Response): Response {
  const origin = corsOrigin(req.headers.get("origin"), env);
  try {
    if (origin) {
      res.headers.set("access-control-allow-origin", origin);
      if (origin !== "*") res.headers.append("vary", "Origin");
    } else {
      res.headers.delete("access-control-allow-origin");
    }
    applySecurityHeaders(res.headers, { secure: isSecureRequest(req, gatewayScheme) });
  } catch {
    // 不可改的响应头：保持原样
  }
  return res;
}

/** 节点间调用的共用令牌比对。默认值 local 不算数，免得单机默认配置被当成可信节点。 */
function nodeTokenMatches(got: string | null, token: string): boolean {
  if (!got || !token || token === "local") return false;
  const a = Buffer.from(got);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function tooBusy(reason: string, retryAfterSec: number): Response {
  const response = json({ error: reason }, 429);
  response.headers.set("retry-after", String(retryAfterSec));
  return response;
}

type OutputRead = {
  text: string;
  source?: "stardust" | "fs" | "none";
  reason?: "ok" | "empty" | "job_gone" | "object_missing" | "gui_placeholder" | "no_key";
};

async function readOutputText(
  id: string,
  kind: "log" | "result",
  rec: TaskRecord | null,
): Promise<OutputRead> {
  let jobGone = false;
  if (!id.startsWith("gui_")) {
    try {
      const text = kind === "log" ? await getTaskLog(env, id) : await getTaskResult(env, id);
      if (text) return { text, source: "stardust", reason: "ok" };
      // API 成功但空串：仍可能 FS 有内容
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/不存在|NotFound/i.test(msg)) jobGone = true;
    }
  }
  const bucket = rec?.outputs?.bucket;
  const key = kind === "log" ? rec?.outputs?.log : rec?.outputs?.result;
  if (!bucket || !key) return { text: "", source: "none", reason: "no_key" };
  if (key.startsWith("gui/")) {
    return { text: "", source: "none", reason: "gui_placeholder" };
  }
  try {
    const body = await getFile(env, fileNs(bucket), bucket, key);
    if (body == null) {
      return {
        text: "",
        source: "none",
        reason: jobGone ? "job_gone" : "object_missing",
      };
    }
    if (!body) return { text: "", source: "fs", reason: "empty" };
    return { text: body, source: "fs", reason: "ok" };
  } catch {
    return {
      text: "",
      source: "none",
      reason: jobGone ? "job_gone" : "object_missing",
    };
  }
}

async function readBusinessFiles(rec: TaskRecord | null): Promise<{
  bucket: string;
  key: string;
  text: string;
  empty: boolean;
  missing: boolean;
}[]> {
  const refs = Array.isArray(rec?.files) ? rec!.files : [];
  const out = [];
  for (const ref of refs) {
    try {
      const body = await getFile(env, fileNs(ref.bucket), ref.bucket, ref.key);
      out.push({
        bucket: ref.bucket,
        key: ref.key,
        text: body ?? "",
        empty: body !== null && body.length === 0,
        missing: body === null,
      });
    } catch {
      out.push({
        bucket: ref.bucket,
        key: ref.key,
        text: "",
        empty: false,
        missing: true,
      });
    }
  }
  return out;
}

async function getTaskDetail(id: string, reqHost: string) {
  let stardust: { job?: JobRow } | null = null;
  try {
    stardust = await getTask(env, id) as { job?: JobRow };
  } catch {
    stardust = null;
  }
  const job = stardust?.job ?? null;
  const view = await enrichTask(id, {
    status: job?.status,
    source: stardust ? "stardust" : "record",
    job,
  }, reqHost);

  const rec = await readTaskRecord(id);
  const [logGot, resultGot, businessFiles] = await Promise.all([
    readOutputText(id, "log", rec),
    readOutputText(id, "result", rec),
    readBusinessFiles(rec),
  ]);
  return {
    ...view,
    record: rec,
    stardust,
    logText: logGot.text,
    resultText: resultGot.text,
    logMeta: { source: logGot.source, reason: logGot.reason },
    resultMeta: { source: resultGot.source, reason: resultGot.reason },
    businessFiles,
    artifacts: {
      log: rec?.outputs?.log
        ? { bucket: rec.outputs.bucket, key: rec.outputs.log, ...logGot }
        : null,
      result: rec?.outputs?.result
        ? { bucket: rec.outputs.bucket, key: rec.outputs.result, ...resultGot }
        : null,
    },
  };
}

async function deleteTask(id: string, caller?: string) {
  if (authzEnabled(env) && caller) {
    const rec = await readTaskRecord(id);
    const role = await requireGrant(env, { subject: caller, namespace, need: "submit" });
    if (role === "submit" && rec?.caller !== caller) {
      throw new GrantDenied(`${caller} 只能取消自己提交的任务。`);
    }
  }
  let cancelled: unknown = null;
  let cancelError: string | null = null;
  if (!id.startsWith("gui_") && !id.startsWith("waiting-")) {
    try {
      cancelled = await cancelTask(env, id);
    } catch (err) {
      cancelError = err instanceof Error ? err.message : String(err);
    }
  }
  const deletedRecord = await deleteRecord(env, namespace, `task/${id}`);
  cargoCache.delete(id);
  invalidateTasksCache();
  return { id, cancelled, cancelError, deletedRecord };
}

async function updateTask(id: string, patch: {
  program?: string;
  node?: string;
  waiting?: boolean;
  note?: string;
}) {
  const rec = await readTaskRecord(id);
  if (!rec) throw new Error(`没有任务记录 ${id}`);
  const next: TaskRecord = {
    ...rec,
    ...(patch.program ? { program: patch.program } : {}),
    ...(patch.node ? { node: patch.node } : {}),
    ...(patch.waiting === undefined ? {} : { waiting: patch.waiting }),
  };
  if (patch.note !== undefined) {
    next.ui = {
      kind: rec.ui?.kind ?? "local",
      url: rec.ui?.url,
      note: patch.note,
      display: rec.ui?.display,
      rfbPort: rec.ui?.rfbPort,
    };
  }
  await putRecord(env, namespace, `task/${id}`, JSON.stringify(next));
  cargoCache.delete(id);
  invalidateTasksCache();
  return next;
}

function safeUploadKey(name: string): string {
  const base = path.basename(name || "upload.bin").replace(/[^\w.\-()+@]+/g, "_");
  return base || `upload-${Date.now().toString(36)}.bin`;
}

async function uploadBytes(
  filename: string,
  bytes: Uint8Array,
  mime?: string,
): Promise<{
  bucket: string;
  key: string;
  bytes: number;
  namespace: string;
  mime?: string;
  name?: string;
}> {
  const health = await s3dfsHealth(env);
  if (!health.ok) throw new Error("分布式FS未就绪。文件暂时不能交接。");
  const key = safeUploadKey(filename);
  await putFile(env, namespace, "files", key, bytes);
  const row = {
    bucket: "files",
    key,
    bytes: bytes.byteLength,
    at: new Date().toISOString(),
    mime: mime || undefined,
    name: filename || undefined,
  };
  recentUploads.unshift(row);
  if (recentUploads.length > 30) recentUploads.length = 30;
  return { ...row, namespace };
}

type NeoAttachment = {
  bucket: string;
  key: string;
  mime?: string;
  bytes?: number;
  name?: string;
};

function enrichNeoMessage(message: string, attachments: NeoAttachment[]): string {
  const text = message.trim();
  if (!attachments.length) return text;
  const lines = attachments.map((a, i) => {
    const kind = (a.mime || "").startsWith("image/")
      ? "图片"
      : (a.mime || "").startsWith("video/")
        ? "视频"
        : (a.mime || "").startsWith("audio/")
          ? "音频"
          : "文件";
    return `${i + 1}. ${kind} ${a.bucket}/${a.key}${a.name ? `（${a.name}）` : ""}${a.mime ? ` · ${a.mime}` : ""}${a.bytes != null ? ` · ${a.bytes} 字节` : ""}`;
  });
  const note = [
    "用户在驾驶台附带了多媒体，已交到分布式FS。",
    "当前 Neo 主链路仍是文本；请结合用户文字与下列附件元数据回答。若需要处理文件内容，说明还缺哪种能力。",
    ...lines,
  ].join("\n");
  return text ? `${text}\n\n${note}` : note;
}

function jobProgramName(job: JobRow): string {
  if (typeof job.program === "string" && job.program) return job.program;
  if (job.program && typeof job.program === "object" && job.program.name) return job.program.name;
  if (Array.isArray(job.command) && job.command.length) return job.command.join(" ");
  if (typeof job.shell === "string" && job.shell) return job.shell;
  return "—";
}

function snapBytes(n: unknown): string {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return "—";
  if (v < 1024) return `${Math.round(v)}B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let x = v;
  let i = -1;
  do {
    x /= 1024;
    i += 1;
  } while (x >= 1024 && i < units.length - 1);
  return `${x.toFixed(x >= 10 || i === 0 ? 1 : 2)}${units[i]}`;
}

async function probeJson(url: string, headers?: Record<string, string>): Promise<Record<string, unknown> | null> {
  try {
    const res = await mosFetch(env, url, { headers, signal: AbortSignal.timeout(2000) });
    if (!res.ok) return null;
    return await res.json() as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** 驾驶台快照：复用 status + 任务列表 + 轻量容量数字，不做逐条 FS 验货。 */
async function buildCockpitSnapshot(): Promise<string> {
  const recordOrigin = serviceOrigin(env, "record");
  const s3Origin = serviceOrigin(env, "s3dfs");
  const [status, listed, kvStats, fsCluster] = await Promise.all([
    buildStatus(),
    listTasks(env, namespace).catch(() => ({ jobs: [] as JobRow[] })),
    probeJson(`${recordOrigin}/_dleveldb/stats`),
    probeJson(`${s3Origin}/_s3dfs/cluster`),
  ]);
  const planes = (status.planes || [])
    .map((p: { title?: string; ok?: boolean; ms?: number }) => {
      const short = (p.title || "")
        .replace("分布式", "")
        .replace(" Agent", "");
      return `${short}${p.ok ? "正常" : "未就绪"}${p.ms != null ? `(${p.ms}ms)` : ""}`;
    })
    .join(" · ");
  const rt = status.runtime as { alive?: number; queued?: number; running?: number } | null;
  const runtimeLine = rt
    ? `运行时：工人 ${rt.alive ?? "—"} · 排队 ${rt.queued ?? "—"} · 运行 ${rt.running ?? "—"}`
    : "运行时：任务面未就绪或暂无概览";
  let freeSum = 0;
  let freeKnown = false;
  const nodes = Array.isArray(fsCluster?.blockNodes) ? fsCluster!.blockNodes as Record<string, unknown>[] : [];
  for (const n of nodes) {
    const free = Number(n.freeBytes);
    if (Number.isFinite(free)) {
      freeSum += free;
      freeKnown = true;
    }
  }
  const capLine = [
    `容量：KVDB 键 ${kvStats?.objects ?? "—"} · ${snapBytes(kvStats?.bytesOnDisk)}`,
    `FS 对象 ${fsCluster?.objects ?? "—"} · 逻辑 ${snapBytes(fsCluster?.bytesLogical)} · 盘上 ${snapBytes(fsCluster?.bytesOnDisk)} · 块剩余 ${freeKnown ? snapBytes(freeSum) : "—"}`,
  ].join("；");
  const jobs = (listed.jobs ?? []).slice(0, 8);
  const jobLines = jobs.length
    ? jobs.map((j) => {
      const id = j.id || "—";
      const st = j.status || "—";
      return `- ${id} · ${st} · ${jobProgramName(j)}`;
    }).join("\n")
    : "- （暂无任务）";
  const uploads = recentUploads.slice(0, 5);
  const uploadLine = uploads.length
    ? `近期上传：${uploads.map((u) => `${u.bucket}/${u.key}`).join(" · ")}`
    : "近期上传：无";
  const lines = [
    `【驾驶台快照】命名空间 ${status.namespace || namespace}`,
    `值班：${status.lead || "—"}`,
    `四分部：${planes || "—"}`,
    runtimeLine,
    capLine,
    "最近任务（最多 8 条，未做 FS 验货）：",
    jobLines,
    uploadLine,
    "说明：问空间/键数/上限请优先调 diag_fs、diag_kvdb、diag_tasks；与工具冲突以工具为准。",
  ];
  let text = lines.join("\n");
  if (text.length > 2800) text = `${text.slice(0, 2790)}\n…(已截断)`;
  return text;
}

async function askNeo(
  message: string,
  session = "cockpit",
  attachments: NeoAttachment[] = [],
  opts: { onTool?: (name: string) => void } = {},
): Promise<{
  reply: string;
  session: string;
  role?: string;
  tools?: string[];
  raw?: unknown;
  attachments?: NeoAttachment[];
}> {
  if (!(await Bun.file(neoBin).exists())) {
    throw new Error("还没有 neo 二进制。先在工人船上执行 sh scripts/install.sh");
  }
  const userPart = enrichNeoMessage(message, attachments).trim();
  if (!userPart) throw new Error("需要说一句话，或附上图片/音视频。");
  let snap: string;
  try {
    snap = await buildCockpitSnapshot();
  } catch {
    snap = "【驾驶台快照】不可用。请先调用 mos_status 或 cluster_status 再回答业务现状。";
  }
  const text = `${snap}\n\n【用户】\n${userPart}`;
  const sid = (session || "cockpit").replace(/[^\w.-]+/g, "_").slice(0, 64) || "cockpit";
  const proc = Bun.spawn([
    neoBin,
    "-c", neoConfig,
    "-j",
    "--no-render",
    "-S", sid,
    "--role", "admin",
    text,
  ], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => {
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }, Number(process.env.CLIENT_NEO_TIMEOUT_MS ?? "120000"));

  // neo 会把 "neo tool: NAME" 打到 stderr；边读边转出去，前端就能逐条显示在做什么。
  const seenTools: string[] = [];
  const stderrP = (async () => {
    const reader = proc.stderr.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let all = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      all += chunk;
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const match = line.replace(/\u001b\[[0-9;]*m/g, "").match(/neo tool:\s*([\w.-]+)/);
        if (match?.[1]) {
          seenTools.push(match[1]);
          try {
            opts.onTool?.(match[1]);
          } catch {
            // 回调出错不影响主流程
          }
        }
      }
    }
    return all;
  })();

  const stdoutP = new Response(proc.stdout).text();
  const [out, stderr] = await Promise.all([stdoutP, stderrP]);
  clearTimeout(timer);
  const code = await proc.exited;
  const trimmed = out.trim();
  if (code !== 0) {
    throw new Error((stderr || trimmed || `neo 退出码 ${code}`).trim());
  }
  try {
    const body = JSON.parse(trimmed) as {
      choices?: { message?: { content?: string } }[];
      neo?: { session?: string; role?: string; tools?: string[] };
    };
    const reply = body.choices?.[0]?.message?.content?.trim() || trimmed;
    const tools = body.neo?.tools?.length ? body.neo.tools : seenTools;
    return {
      reply,
      session: body.neo?.session || sid,
      role: body.neo?.role,
      tools: tools.length ? tools : undefined,
      raw: body,
      attachments,
    };
  } catch {
    return { reply: trimmed || "(没有回复)", session: sid, attachments };
  }
}

const METRICS_TTL_MS = 5_000;
let metricsCache: { text: string; at: number } | null = null;
let metricsFlight: Promise<string> | null = null;

const serviceReconciler = startServiceReconciler(
  () => createKvServiceStoreDeps(env, namespace, {
    audit: (entry) => writeAudit(entry).catch(() => undefined),
  }),
  {
    intervalSec: env.MOS_SERVICE_RECONCILE_SEC !== undefined ? Number(env.MOS_SERVICE_RECONCILE_SEC) : 15,
    actor: "gateway-reconciler",
  },
);

const modelKv = createHybridModelKv(env, namespace, path.join(root, "var/models-state.json"));
const modelKeyAuth = createModelApiKeyAuthorizer(modelKv);
const s3Storage = {
  async getBytes(bucket: string, key: string): Promise<Uint8Array | null> {
    const res = await getFileBytes(env, namespace, bucket, key);
    return res ? new Uint8Array(res.bytes) : null;
  },
  async putBytes(bucket: string, key: string, bytes: Uint8Array): Promise<void> {
    await putFile(env, namespace, bucket, key, bytes);
  },
};

const modelManager = new ModelProcessManager({
  root,
  basePort: Number(env.MOS_MODEL_PORT_BASE ?? process.env.MOS_MODEL_PORT_BASE ?? "18100") || 18100,
  downloadS3: async (bucket, key) => {
    const bytes = await s3Storage.getBytes(bucket, key);
    if (!bytes) throw new Error(`S3DFS 未找到对象 ${bucket}/${key}`);
    return bytes;
  },
});

const selfNodeId = localNodeId(env);
const advertiseHost = (env.MOS_ADVERTISE_HOST || env.MOS_PUBLIC_HOST || lanAddresses()[0] || "127.0.0.1").trim();
const replicaRuntime = new ReplicaRuntime({
  root,
  host: advertiseHost === "127.0.0.1" ? "127.0.0.1" : "0.0.0.0",
  basePort: Number(env.MOS_RUNTIME_PORT_BASE ?? process.env.MOS_RUNTIME_PORT_BASE ?? "19100") || 19100,
  maxPort: 19999,
  storage: s3Storage,
});

const distributedRuntime = new DistributedRuntimeCoordinator({
  kv: modelKv,
  runtime: replicaRuntime,
  selfNodeId,
  advertiseHost,
  zone: (env.MOS_ZONE || env.MOS_BAY || "").trim() || undefined,
  listOnlineNodes: async () => {
    const workers = await listWorkers(env).catch(() => []);
    return workers.map((w) => nodeFromWorker(w)).filter((n): n is Node => n !== null);
  },
  syncIntervalMs: env.MOS_RUNTIME_SYNC_MS !== undefined ? Number(env.MOS_RUNTIME_SYNC_MS) : 5000,
});

// 启动时自动拉起已持久化且启用的在线模型，并触发首轮跨机常驻多副本同步
void listModelSpecs(modelKv)
  .then(async (specs) => {
    for (const spec of specs) {
      if (spec.enabled) {
        await modelManager.deploy(spec).catch((err) => {
          console.error(`自动拉起模型 ${spec.name} 失败:`, err instanceof Error ? err.message : err);
        });
      }
    }
  })
  .catch(() => {});

void distributedRuntime.syncOnce().catch((err) => {
  console.error("首轮跨机常驻服务同步失败:", err instanceof Error ? err.message : err);
});

async function collectMetricsText(): Promise<string> {
  const now = Date.now();
  if (metricsCache && now - metricsCache.at < METRICS_TTL_MS) {
    return metricsCache.text;
  }
  if (metricsFlight) return metricsFlight;
  metricsFlight = (async () => {
    const s3Start = Date.now();
    const svcDeps = createKvServiceStoreDeps(env, namespace);
    const [listed, workers, disk, alertState, neoProm] = await Promise.all([
      listTasks(env, namespace).catch(() => ({ jobs: [] as { status?: string }[] })) as Promise<{ jobs?: { status?: string }[] }>,
      listWorkers(env).catch(() => []),
      s3dfsHealth(env).then((res) => ({ res, ms: Date.now() - s3Start })),
      readAlertState(svcDeps).catch(() => ({ level: "normal" as const })),
      neoTelemetryProm({ neoBin, neoConfig, cwd: root }).catch(() => ""),
    ]);
    const jobs = listed.jobs ?? [];
    const body = (disk.res.body && typeof disk.res.body === "object")
      ? disk.res.body as { replicaShort?: number; liveBlocks?: number }
      : {};
    const maxSkew = workers.reduce((m, row) => Math.max(m, Math.abs(row.skewMs ?? 0)), 0);
    const recStat = serviceReconciler.status();
    const alertNum = alertState.level === "red-alert" ? 2 : alertState.level === "yellow" ? 1 : 0;
    const baseText = renderMetrics({
      queueDepth: jobs.filter((job) => job.status === "queued").length,
      running: jobs.filter((job) => job.status === "running").length,
      succeeded: jobs.filter((job) => job.status === "succeeded").length,
      failed: jobs.filter((job) => job.status === "failed").length,
      workersAlive: workers.filter((row) => !row.stale && !row.late).length,
      workersBusy: workers.filter((row) => !row.stale && (row.slots ?? 0) > 0 && (row.active ?? 0) >= (row.slots ?? 0)).length,
      workersOffline: workers.filter((row) => row.stale && !row.drain).length,
      workersMaxSkewMs: Math.round(maxSkew),
      storageOk: disk.res.ok,
      replicaShort: Number(body.replicaShort ?? 0),
      s3dfsHealthMs: disk.ms,
      tlsCertDaysLeft: env.MOS_TLS === "1" ? certDaysLeft(env.MOS_TLS_CERT) : undefined,
      gatewayRssBytes: process.memoryUsage().rss,
      gatewayUptimeSeconds: Math.max(0, Math.floor((Date.now() - gatewayStartedAt) / 1000)),
      servicesDesired: recStat.lastDesired,
      servicesHealthy: recStat.lastHealthy,
      servicesUnschedulable: recStat.lastUnschedulable,
      fleetAlertLevel: alertNum,
    });
    const text = neoProm ? `${baseText}${neoProm}\n` : baseText;
    metricsCache = { text, at: Date.now() };
    return text;
  })().finally(() => {
    metricsFlight = null;
  });
  return metricsFlight;
}

const gatewayTls = mosTls(env);
const gatewayScheme = gatewayTls ? "https" : "http";
const server = Bun.serve({
  hostname: "0.0.0.0",
  port,
  // 对外用本机节点证书。浏览器不带客户端证书，所以这里不要求双向校验。
  ...(gatewayTls ? { tls: { cert: gatewayTls.cert, key: gatewayTls.key } } : {}),
  // Bun 默认 10s 就掐断请求；stardust 的列表接口在任务多时要 8s 以上，
  // 一旦叠加就会 502。放宽到 120s，真正的超时由各客户端的 AbortSignal 管。
  idleTimeout: 120,
  async fetch(req, srv) {
    return withCors(req, await (async (): Promise<Response> => {
    const url = new URL(req.url);
    const reqHost = req.headers.get("host") || `127.0.0.1:${port}`;

    if (req.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
          "access-control-allow-headers": "content-type,authorization,x-mos-caller",
        },
      });
    }

    try {
      // 对外 OpenAI 兼容模型推理 API：支持独立 mos_sk_... 密钥、网关令牌或已登录控制台会话
      if (
        (url.pathname === "/v1/models" && req.method === "GET")
        || ((url.pathname === "/v1/chat/completions" || url.pathname === "/v1/completions" || url.pathname === "/v1/embeddings") && req.method === "POST")
      ) {
        let inferBody: Record<string, unknown> | null = null;
        if (req.method === "POST") {
          try {
            inferBody = await req.json() as Record<string, unknown>;
          } catch {
            return json({ error: { message: "请求体不是合法 JSON", type: "invalid_request_error" } }, 400);
          }
        }
        const requestedModel = typeof inferBody?.model === "string" ? inferBody.model.trim() : undefined;
        const authHeader = req.headers.get("authorization") ?? "";
        const bearer = authHeader.replace(/^Bearer\s+/i, "").trim();
        let allowedModels: string[] | null = null;
        let apiActor = "anonymous";

        if (bearer.startsWith("mos_sk_")) {
          const checked = await modelKeyAuth.verify(authHeader, requestedModel);
          if (!checked.ok) {
            const headers: Record<string, string> = { "content-type": "application/json; charset=utf-8" };
            if (checked.retryAfterSec) headers["retry-after"] = String(checked.retryAfterSec);
            return new Response(
              JSON.stringify({ error: { message: checked.error, type: checked.status === 429 ? "rate_limit_error" : "authentication_error" } }),
              { status: checked.status, headers },
            );
          }
          allowedModels = checked.key.models;
          apiActor = `apikey:${checked.key.name}`;
        } else if (gatewayToken && bearer && bearer.length === gatewayToken.length && timingSafeEqual(Buffer.from(bearer), Buffer.from(gatewayToken))) {
          allowedModels = ["*"];
          apiActor = "gateway-token";
        } else {
          const cookieSess = await verifyActiveSession(env, sessionFromRequest(req)).catch(() => null);
          if (cookieSess) {
            allowedModels = ["*"];
            apiActor = cookieSess.name;
          } else if (loginEnabled(env) || gatewayToken) {
            return json({ error: { message: "需要有效的模型 API Key（Authorization: Bearer mos_sk_...）或登录会话", type: "authentication_error" } }, 401);
          }
        }

        if (url.pathname === "/v1/models" && req.method === "GET") {
          return json(modelManager.openAiModelsPayload(allowedModels));
        }
        const res = await modelManager.proxyInference(
          url.pathname as "/v1/chat/completions" | "/v1/completions" | "/v1/embeddings",
          inferBody ?? {},
          { signal: req.signal },
        );
        void writeAudit({
          action: "model.infer",
          target: `model/${requestedModel ?? "unknown"}`,
          ok: res.ok,
          detail: { by: apiActor, endpoint: url.pathname, status: res.status, replica: res.headers.get("x-mos-replica") ?? undefined },
        }).catch(() => {});
        return res;
      }

      // 通用不掉线多副本业务服务全集群跨机路由（如 /svc/<name>/* 或业务声明的任意 routePrefix）
      const matchedRuntime = await distributedRuntime.matchClusterRoute(url.pathname);
      if (matchedRuntime) {
        const svcName = matchedRuntime.spec.name;
        const authHeader = req.headers.get("authorization") ?? "";
        const bearer = authHeader.replace(/^Bearer\s+/i, "").trim();
        let apiActor = "anonymous";
        if (bearer.startsWith("mos_sk_")) {
          const checked = await modelKeyAuth.verify(authHeader, svcName);
          if (!checked.ok) {
            const headers: Record<string, string> = { "content-type": "application/json; charset=utf-8" };
            if (checked.retryAfterSec) headers["retry-after"] = String(checked.retryAfterSec);
            return new Response(JSON.stringify({ error: checked.error }), { status: checked.status, headers });
          }
          apiActor = `apikey:${checked.key.name}`;
        } else if (gatewayToken && bearer && bearer.length === gatewayToken.length && timingSafeEqual(Buffer.from(bearer), Buffer.from(gatewayToken))) {
          apiActor = "gateway-token";
        } else {
          const cookieSess = await verifyActiveSession(env, sessionFromRequest(req)).catch(() => null);
          if (cookieSess) {
            apiActor = cookieSess.name;
          } else if (matchedRuntime.spec.publicApi && (loginEnabled(env) || gatewayToken)) {
            return json({ error: "需要有效的 API Key（Authorization: Bearer mos_sk_...）或登录会话" }, 401);
          }
        }
        const proxied = await distributedRuntime.proxyClusterHttp(req, url.pathname, url.search);
        if (proxied) {
          void writeAudit({
            action: "runtime.proxy",
            target: `svc/${svcName}`,
            ok: proxied.ok,
            detail: {
              by: apiActor,
              method: req.method,
              path: url.pathname,
              status: proxied.status,
              node: proxied.headers.get("x-mos-node") ?? undefined,
              replica: proxied.headers.get("x-mos-replica") ?? undefined,
            },
          }).catch(() => {});
          return proxied;
        }
      }

      if (!gatewayAllowed({
        method: req.method,
        pathname: url.pathname,
        authorization: req.headers.get("authorization"),
        token: gatewayToken,
      })) {
        return json({ error: "需要令牌" }, 401);
      }

      if (req.method === "GET" && url.pathname === "/health") {
        return json({ ok: true, service: "mos-gateway" });
      }
      if (url.pathname === "/metrics" && req.method === "GET") {
        const text = await collectMetricsText();
        return new Response(text, { headers: { "content-type": "text/plain; version=0.0.4; charset=utf-8" } });
      }
      if (url.pathname === "/api/login" && req.method === "POST") {
        let body: { name?: string; password?: string };
        try {
          body = await req.json() as { name?: string; password?: string };
        } catch {
          return json({ error: "请求体不是合法 JSON" }, 400);
        }
        if (!body?.name || !body?.password) return json({ error: "需要 name 和 password" }, 400);
        const clientIp = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || srv.requestIP(req)?.address || "unknown";
        const allowed = loginLimiter.check(clientIp, body.name);
        if (!allowed.ok) {
          await writeAudit({
            action: "auth.login",
            target: `user/${body.name}`,
            ok: false,
            detail: { ip: clientIp, locked: true },
            error: allowed.reason,
          }).catch(() => {});
          return tooBusy(allowed.reason, allowed.retryAfterSec);
        }
        let ok = false;
        try {
          ok = await verifyPassword(env, body.name, body.password);
        } catch {
          ok = false;
        }
        if (!ok) {
          const failed = loginLimiter.fail(clientIp, body.name);
          await writeAudit({
            action: "auth.login",
            target: `user/${body.name}`,
            ok: false,
            detail: { ip: clientIp, attempts: failed.attempts, locked: failed.locked },
            error: failed.locked ? "登录失败次数过多，已临时锁定" : "用户名或密码不对",
          }).catch(() => {});
          if (failed.locked) {
            return tooBusy(`登录失败次数过多，请 ${failed.retryAfterSec} 秒后再试`, failed.retryAfterSec);
          }
          return json({ error: "用户名或密码不对" }, 401);
        }
        loginLimiter.reset(clientIp, body.name);
        const userRec = await readUser(env, body.name).catch(() => null);
        const token = signSession(env, body.name, Date.now(), undefined, userRec?.tokenVersion ?? 1);
        await writeAudit({
          action: "auth.login",
          target: `user/${body.name}`,
          ok: true,
          detail: { ip: clientIp },
        }).catch(() => {});
        const response = json({ ok: true, name: body.name, session: token });
        response.headers.append("set-cookie", sessionCookieHeader(token, { secure: isSecureRequest(req, gatewayScheme) }));
        return response;
      }
      if (url.pathname === "/api/logout" && req.method === "POST") {
        const current = loginEnabled(env) ? readSession(env, sessionFromRequest(req)) : null;
        if (current) {
          await writeAudit({ action: "auth.logout", target: `user/${current.name}`, ok: true }).catch(() => {});
        }
        const response = json({ ok: true });
        response.headers.append("set-cookie", clearSessionCookieHeader({ secure: isSecureRequest(req, gatewayScheme) }));
        return response;
      }

      const rawSession = loginEnabled(env) ? readSession(env, sessionFromRequest(req)) : null;
      const session = rawSession && (await verifyActiveSession(env, rawSession)) ? rawSession : null;
      const rawNs = req.headers.get("x-mos-namespace")?.trim() || url.searchParams.get("ns")?.trim() || "";
      let reqNs = namespace;
      if (rawNs) {
        try {
          reqNs = checkNamespace(rawNs);
        } catch {
          return json({ error: `命名空间 ${JSON.stringify(rawNs)} 不合法` }, 400);
        }
      }
      if (url.pathname === "/api/me" && req.method === "GET") {
        if (loginEnabled(env) && !session) {
          return json({ authenticated: false, loginRequired: true, namespace: reqNs, error: "需要登录" }, 401);
        }
        const name = session?.name || requestCaller(req);
        const grantRec = authzEnabled(env) ? await readGrant(env, name).catch(() => null) : null;
        const role = authzEnabled(env) ? (grantRec?.roles[reqNs] ?? null) : "ops";
        const namespaces = [...new Set([namespace, ...Object.keys(grantRec?.roles ?? {})])].sort();
        return json({
          authenticated: true,
          loginRequired: loginEnabled(env),
          name,
          namespace: reqNs,
          defaultNamespace: namespace,
          namespaces,
          role,
          ...(session ? { expiresAt: session.expiresAt } : {}),
        });
      }
      if (url.pathname === "/api/me/password" && req.method === "POST") {
        if (!session) return json({ error: "需要登录" }, 401);
        let body: { oldPassword?: string; newPassword?: string };
        try {
          body = await req.json() as { oldPassword?: string; newPassword?: string };
        } catch {
          return json({ error: "请求体不是合法 JSON" }, 400);
        }
        if (!body?.oldPassword || !body?.newPassword) return json({ error: "需要 oldPassword 和 newPassword" }, 400);
        try {
          const updated = await changePassword(env, session.name, body.oldPassword, body.newPassword);
          const freshToken = signSession(env, session.name, Date.now(), undefined, updated.tokenVersion ?? 1);
          await writeAudit({ action: "auth.password", target: `user/${session.name}`, ok: true }).catch(() => {});
          const response = json({ ok: true });
          response.headers.append("set-cookie", sessionCookieHeader(freshToken, { secure: isSecureRequest(req, gatewayScheme) }));
          return response;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await writeAudit({ action: "auth.password", target: `user/${session.name}`, ok: false, error: msg }).catch(() => {});
          return json({ error: msg }, 400);
        }
      }
      // 节点之间的滚动升级调用带集群共用的 STARDUST_TOKEN（浏览器拿不到），只对 /api/rollout/node 生效。
      const nodeCall = url.pathname === "/api/rollout/node" && nodeTokenMatches(req.headers.get("x-mos-node-token"), env.STARDUST_TOKEN ?? "");
      if (loginEnabled(env) && !session && !nodeCall && url.pathname !== "/api/status") {
        return json({ error: "需要登录" }, 401);
      }
      const caller = session?.name || (nodeCall ? "mos-node" : requestCaller(req));
      if (authzEnabled(env) && !nodeCall && (url.pathname.startsWith("/api/") || url.pathname.startsWith("/proxy/"))) {
        const isWorkerDrain = /^\/api\/workers\/[^/]+\/drain$/.test(url.pathname);
        const isAdminOrBackup = url.pathname.startsWith("/api/admin/") || url.pathname === "/api/backups" || url.pathname.startsWith("/api/backups/");
        const isQuotaWrite = url.pathname === "/api/quota" && req.method !== "GET";
        const isFleetControlWrite = (
          url.pathname === "/api/services"
          || url.pathname.startsWith("/api/services/")
          || url.pathname === "/api/alert-level"
          || url.pathname === "/api/rt-releases/verify"
          || url.pathname === "/api/models"
          || url.pathname.startsWith("/api/models/")
          || url.pathname === "/api/runtime/services"
          || url.pathname.startsWith("/api/runtime/services/")
          || url.pathname.startsWith("/api/neo/approvals/")
        ) && req.method !== "GET";
        const isQuickRunRestricted = url.pathname === "/api/run-command" && env.MOS_QUICK_RUN_SUBMIT?.trim() !== "1";
        const need: GrantRole = url.pathname === "/api/audit"
          || url.pathname === "/api/verify"
          || url.pathname === "/api/rollout/node"
          || isWorkerDrain
          || isAdminOrBackup
          || isQuotaWrite
          || isFleetControlWrite
          || isQuickRunRestricted
          ? "ops"
          : req.method === "GET" ? "read" : "submit";
        try {
          await requireGrant(env, { subject: caller, namespace: reqNs, need });
        } catch (err) {
          if (err instanceof GrantDenied) {
            await operator.audit({ action: "authz.gateway", target: `${reqNs}:${url.pathname}`, ok: false, error: err.message });
            return json({ error: err.message }, 403);
          }
          throw err;
        }
      }

      const workbench = await handleWorkbench(req, url, {
        root,
        env,
        namespace,
        neoConfig,
        json,
        askNeo: async (message, session, opts) => {
          const replied = await askNeo(message, session, [], opts);
          return { reply: replied.reply, session: replied.session, tools: replied.tools };
        },
      });
      if (workbench) return workbench;

      if (url.pathname === "/api/neo/doctor" && req.method === "GET") {
        const res = await neoDoctor({ neoBin, neoConfig, cwd: root });
        return json(res, res.ok ? 200 : 503);
      }
      if (url.pathname === "/api/neo/telemetry" && req.method === "GET") {
        const res = await neoTelemetryJson({ neoBin, neoConfig, cwd: root });
        return json(res, res.ok ? 200 : 503);
      }
      if (url.pathname === "/api/neo/approvals" && req.method === "GET") {
        const res = await neoApproveList({ neoBin, neoConfig, cwd: root });
        return json(res, res.ok ? 200 : 503);
      }
      const neoApprAct = url.pathname.match(/^\/api\/neo\/approvals\/([^/]+)\/(sign|reject|exec)$/);
      if (neoApprAct && req.method === "POST") {
        const ticketId = decodeURIComponent(neoApprAct[1]!);
        const action = neoApprAct[2] as "sign" | "reject" | "exec";
        let body: { role?: string; reason?: string } = {};
        try {
          body = await req.json() as typeof body;
        } catch {
          // optional empty body
        }
        try {
          const res = await neoApproveAction({ neoBin, neoConfig, cwd: root }, {
            action,
            ticketId,
            by: caller,
            role: body.role,
            reason: body.reason,
          });
          await writeAudit({
            action: `neo.approve.${action}`,
            target: `approval/${ticketId}`,
            ok: res.ok,
            detail: { by: caller, role: body.role, reason: body.reason },
            ...(res.ok ? {} : { error: res.error }),
          }).catch(() => {});
          return json(res, res.ok ? 200 : 400);
        } catch (err) {
          return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      if (url.pathname === "/api/neo/goals" && req.method === "GET") {
        const res = await neoGoalList({ neoBin, neoConfig, cwd: root });
        return json(res, res.ok ? 200 : 503);
      }
      const neoGoalOne = url.pathname.match(/^\/api\/neo\/goals\/([^/]+)$/);
      if (neoGoalOne && req.method === "GET") {
        try {
          const res = await neoGoalStatus({ neoBin, neoConfig, cwd: root }, decodeURIComponent(neoGoalOne[1]!));
          return json(res, res.ok ? 200 : 404);
        } catch (err) {
          return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      if (url.pathname === "/api/neo/audit/verify" && req.method === "GET") {
        const res = await neoAuditVerify({ neoBin, neoConfig, cwd: root });
        return json(res, res.ok ? 200 : 500);
      }
      if (url.pathname === "/api/status") {
        return json(await buildStatus());
      }
      if (url.pathname === "/api/logs" && req.method === "GET") {
        const listed = await listTasks(env, namespace) as { jobs?: { id?: string }[] };
        const ids = (listed.jobs ?? []).map((job) => job.id).filter((id): id is string => Boolean(id)).slice(0, 40);
        const q = url.searchParams.get("q") ?? "";
        const job = url.searchParams.get("job");
        return json({ hits: await searchTaskLogs(env, job ? [job] : ids, q) });
      }
      if (url.pathname === "/api/capacity" && req.method === "GET") {
        const workers = await listWorkers(env).catch(() => []);
        return json({ specs: capacityOverview(workers) });
      }
      if (url.pathname === "/api/callback-dead" && req.method === "GET") {
        const res = await mosFetch(env, `${serviceOrigin(env, "stardust")}/v1/callback-dead`, {
          headers: { authorization: `Bearer ${env.STARDUST_TOKEN ?? ""}` },
        });
        return json(await res.json(), res.status);
      }
      const deadResend = url.pathname.match(/^\/api\/callback-dead\/([^/]+)\/resend$/);
      if (deadResend && req.method === "POST") {
        const res = await mosFetch(env, `${serviceOrigin(env, "stardust")}/v1/callback-dead/${encodeURIComponent(deadResend[1] ?? "")}/resend`, {
          method: "POST",
          headers: { authorization: `Bearer ${env.STARDUST_TOKEN ?? ""}` },
        });
        return json(await res.json(), res.status);
      }
      if (url.pathname === "/api/logs/follow" && req.method === "GET") {
        const id = url.searchParams.get("job") ?? "";
        if (!id) return json({ error: "需要 job" }, 400);
        const stream = new ReadableStream({
          async start(controller) {
            const encoder = new TextEncoder();
            let last = "";
            for (let i = 0; i < 120; i += 1) {
              const text = await getTaskLog(env, id).catch(() => "");
              if (text !== last) {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({ text })}\n\n`));
                last = text;
              }
              await Bun.sleep(1000);
            }
            controller.close();
          },
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
      }
      if (url.pathname === "/api/scale" && req.method === "GET") {
        const workers = await listWorkers(env).catch(() => []);
        const listed = await listTasks(env, namespace).catch(() => ({ jobs: [] })) as { jobs?: { status?: string; label?: string | null }[] };
        const queued: Record<string, number> = {};
        for (const job of listed.jobs ?? []) {
          if (job.status !== "queued") continue;
          const label = job.label || "普通";
          queued[label] = (queued[label] ?? 0) + 1;
        }
        return json({ specs: capacityOverview(workers, queued) });
      }
      if (url.pathname === "/api/health-plan") {
        const status = await buildStatus() as { planes?: { title?: string; ok?: boolean }[]; tasks?: { failed?: number } };
        const plane = (title: string) => status.planes?.find((row) => row.title === title)?.ok !== false;
        return json(healthPlan({
          recordOk: plane("分布式KVDB"),
          storageOk: plane("分布式FS"),
          taskOk: plane("分布式任务"),
          queueOk: plane("分布式任务"),
          verifyFailed: status.tasks?.failed,
        }));
      }
      if (url.pathname === "/api/storage") {
        return json(await buildStorage());
      }
      if (url.pathname === "/api/audit" && req.method === "GET") {
        // 按本次请求的主体（登录名或调用方）核对，不按网关进程自己的身份。
        await requireGrant(env, { subject: caller, namespace: reqNs, need: "ops" });
        return json(await buildAudit(Number(url.searchParams.get("limit") ?? "50") || 50));
      }
      if (url.pathname === "/api/nodes" && req.method === "GET") {
        return json(await buildNodes());
      }
      if (url.pathname === "/api/programs" && req.method === "GET") {
        const dir = path.join(root, "programs");
        const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
        const programs = (await Promise.all(entries
          .filter((e) => e.isFile() && e.name.endsWith(".json"))
          .map(async (e) => {
            const rel = `programs/${e.name}`;
            try {
              const p = await Bun.file(path.join(dir, e.name)).json() as Program & { description?: string };
              return {
                name: p.name || e.name.replace(/\.json$/, ""),
                path: rel,
                description: typeof p.description === "string" ? p.description : "",
                gui: wantGui(p),
              };
            } catch {
              return null;
            }
          }))).filter((x): x is { name: string; path: string; description: string; gui: boolean } => x !== null)
          .sort((a, b) => a.name.localeCompare(b.name));
        return json({ programs });
      }
      if (url.pathname === "/api/preflight" && req.method === "GET") {
        const token = env.STARDUST_TOKEN ?? "";
        const [recordOk, disk, stardustOk, workers, members] = await Promise.all([
          probe(`${serviceOrigin(env, "record")}/_dleveldb/chord/ping`).then((p) => p.ok),
          s3dfsHealth(env),
          probe(`${serviceOrigin(env, "stardust")}/health`, token ? { authorization: `Bearer ${token}` } : undefined).then((p) => p.ok),
          listWorkers(env).catch(() => []),
          pullMemberTable(memberStore(env), null).catch(() => null),
        ]);
        const diskBody = (disk.body && typeof disk.body === "object" ? disk.body : {}) as { lost?: number };
        const aliveMos = workers.filter((w) => nodeFromWorker(w) !== null);
        const maxSkewMs = workers.reduce((max, w) => Math.max(max, Math.abs(w.skewMs ?? 0)), 0);
        const activeMembers = (members?.members ?? []).filter((m) => m.status === "active").length;
        return json(evaluatePreflight({
          mode: "prod",
          env,
          recordOk,
          s3dfsOk: disk.ok,
          s3dfsLost: Number(diskBody.lost ?? 0),
          stardustOk,
          aliveWorkers: aliveMos.length,
          maxSkewMs,
          memberCount: activeMembers,
          tlsDaysLeft: env.MOS_TLS === "1" ? certDaysLeft(env.MOS_TLS_CERT) : undefined,
        }));
      }
      if (url.pathname === "/api/quota" && req.method === "GET") {
        const [quota, usage] = await Promise.all([
          readQuota(env, reqNs).catch(() => null),
          namespaceUsage(env, reqNs).catch(() => ({ running: 0, cpuHours: 0, gpuHours: 0, storageMiB: 0 })),
        ]);
        return json({ namespace: reqNs, quota, usage });
      }
      if (url.pathname === "/api/quota" && req.method === "PUT") {
        let body: Record<string, unknown>;
        try {
          body = await req.json() as Record<string, unknown>;
        } catch {
          return json({ error: "请求体不是合法 JSON" }, 400);
        }
        const next: Quota = {};
        for (const key of ["concurrent", "cpuHours", "gpuHours", "storageMiB"] as const) {
          const raw = body[key];
          if (raw === undefined || raw === null || raw === "") continue;
          const n = Number(raw);
          if (!Number.isFinite(n) || n < 0) return json({ error: `配额项 ${key} 不合法` }, 400);
          next[key] = n;
        }
        await writeQuota(env, reqNs, next);
        await writeAudit({ action: "quota.set", target: `quota/${reqNs}`, ok: true, detail: { by: caller, quota: next } }).catch(() => {});
        return json({ ok: true, namespace: reqNs, quota: next });
      }
      if (url.pathname === "/api/cron" && req.method === "GET") {
        const crons = await listCrons(env).catch(() => []);
        return json({ crons });
      }
      if (url.pathname === "/api/cron" && req.method === "POST") {
        let body: { id?: string; intervalSec?: number; dailyAt?: string | null; weekdays?: boolean; shell?: string | null; program?: string | null };
        try {
          body = await req.json() as typeof body;
        } catch {
          return json({ error: "请求体不是合法 JSON" }, 400);
        }
        if (body.shell && authzEnabled(env) && env.MOS_QUICK_RUN_SUBMIT?.trim() !== "1") {
          await requireGrant(env, { subject: caller, namespace: reqNs, need: "ops" });
        }
        try {
          const cron = await putCron(env, {
            ...(body.id?.trim() ? { id: body.id.trim() } : {}),
            ...(body.intervalSec ? { intervalSec: Math.round(Number(body.intervalSec)) } : {}),
            ...(body.dailyAt ? { dailyAt: body.dailyAt.trim() } : {}),
            weekdays: body.weekdays === true,
            ...(body.shell?.trim() ? { shell: body.shell.trim() } : {}),
            ...(body.program?.trim() ? { program: body.program.trim() } : {}),
          });
          await writeAudit({ action: "cron.create", target: `cron/${cron.id}`, ok: true, detail: { by: caller } }).catch(() => {});
          return json({ ok: true, cron }, 201);
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      const cronDelMatch = url.pathname.match(/^\/api\/cron\/([^/]+)$/);
      if (cronDelMatch && req.method === "DELETE") {
        const id = decodeURIComponent(cronDelMatch[1]!);
        try {
          await deleteCron(env, id);
          await writeAudit({ action: "cron.delete", target: `cron/${id}`, ok: true, detail: { by: caller } }).catch(() => {});
          return json({ ok: true, id });
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      const makeServiceDeps = () => createKvServiceStoreDeps(env, namespace, {
        audit: (entry) => writeAudit(entry).catch(() => undefined),
        listRunningTasks: async () => {
          const listed = await listTasks(env, reqNs).catch(() => ({ jobs: [] as { id?: string; status?: string; namespace?: string; priority?: number; createdAt?: string }[] }));
          const jobs = (listed as { jobs?: { id?: string; status?: string; namespace?: string; priority?: number; createdAt?: string }[] }).jobs ?? [];
          return jobs
            .filter((j) => j.id && j.status === "running")
            .map((j) => ({
              ...buildTaskRecord({
                id: j.id!,
                program: "running-job",
                namespace: j.namespace || reqNs,
                outputs: jobOutputKeys(j.namespace || reqNs, j.id!),
              }),
              state: "running" as const,
              priority: typeof j.priority === "number" ? j.priority : 0,
              startedAt: j.createdAt ? Date.parse(j.createdAt) || Date.now() : Date.now(),
            }));
        },
      });
      if (url.pathname === "/api/services" && req.method === "GET") {
        const deps = makeServiceDeps();
        const [alert, specs, instances, nodes] = await Promise.all([
          readAlertState(deps),
          listServiceSpecs(deps),
          listServiceInstances(deps),
          deps.listOnlineNodes(),
        ]);
        const onlineIds = new Set(nodes.map((n) => n.id));
        const items = specs.map((spec) => {
          const desired = Math.max(0, spec.alertReplicas?.[alert.level] ?? spec.replicas);
          const own = instances.filter((i) => i.service === spec.name && i.namespace === spec.namespace);
          const healthy = own.filter((i) => i.healthy && onlineIds.has(i.nodeId));
          const zones = new Set(healthy.map((i) => i.zone || "default"));
          return {
            ...spec,
            desired,
            healthy: healthy.length,
            zonesCovered: zones.size,
            instances: own.map((i) => ({ ...i, online: onlineIds.has(i.nodeId) })),
          };
        });
        return json({ alert, onlineNodes: nodes.length, services: items, reconciler: serviceReconciler.status() });
      }
      if (url.pathname === "/api/services" && req.method === "POST") {
        let body: { preset?: string; replicas?: number; service?: Partial<ServiceSpec> } & Partial<ServiceSpec>;
        try {
          body = await req.json() as typeof body;
        } catch {
          return json({ error: "请求体不是合法 JSON" }, 400);
        }
        const deps = makeServiceDeps();
        try {
          if (body.preset === "starship") {
            const nodes = await deps.listOnlineNodes();
            const defaultReplicas = body.replicas ?? Math.max(1, Math.min(3, nodes.length || 2));
            for (const preset of starshipServicePresets(defaultReplicas)) {
              await upsertServiceSpec(deps, preset, caller);
            }
          } else {
            const src = body.service ?? body;
            const name = String(src.name ?? "").trim();
            const svcNs = String(src.namespace ?? reqNs).trim() || reqNs;
            const replicas = Number(src.replicas ?? 1);
            await upsertServiceSpec(deps, {
              name,
              namespace: svcNs,
              replicas,
              stateful: Boolean(src.stateful),
              criticality: src.criticality ?? "normal",
              alertReplicas: src.alertReplicas,
              program: {
                name: src.program?.name || `${name}-svc`,
                os: src.program?.os || "linux",
                arch: src.program?.arch || "any",
                runtimeProfile: "service",
                resources: src.program?.resources ?? { cpu: 1, memoryMiB: 256 },
              },
            }, caller);
          }
          const reconciled = await reconcileAndPersistServices(deps, { actor: caller });
          return json({ ok: true, ...reconciled }, 201);
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      if (url.pathname === "/api/services/reconcile" && req.method === "POST") {
        const deps = makeServiceDeps();
        const reconciled = await reconcileAndPersistServices(deps, { actor: caller });
        return json({ ok: true, ...reconciled });
      }
      const svcDelMatch = url.pathname.match(/^\/api\/services\/([^/]+)$/);
      if (svcDelMatch && req.method === "DELETE") {
        const name = decodeURIComponent(svcDelMatch[1]!);
        const svcNs = url.searchParams.get("ns")?.trim() || reqNs;
        const deps = makeServiceDeps();
        try {
          await removeServiceSpec(deps, svcNs, name, caller);
          return json({ ok: true, namespace: svcNs, name });
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      if (url.pathname === "/api/alert-level" && req.method === "GET") {
        const deps = makeServiceDeps();
        return json({ alert: await readAlertState(deps) });
      }
      if (url.pathname === "/api/alert-level" && req.method === "POST") {
        let body: { level?: string; reason?: string; dryRun?: boolean; preemptLimit?: number };
        try {
          body = await req.json() as typeof body;
        } catch {
          return json({ error: "请求体不是合法 JSON" }, 400);
        }
        if (!isValidAlertLevel(body.level)) {
          return json({ error: "警戒等级只能是 normal、yellow 或 red-alert" }, 400);
        }
        const deps = makeServiceDeps();
        const out = await transitionAlertLevel(deps, {
          level: body.level,
          reason: body.reason,
          actor: caller,
          dryRun: body.dryRun === true,
          preemptLimit: body.preemptLimit,
        });
        return json({ ok: true, ...out });
      }
      if (url.pathname === "/api/rt-releases" && req.method === "GET") {
        const deps = makeServiceDeps();
        return json({ releases: await listRtReleases(deps) });
      }
      if (url.pathname === "/api/rt-releases/verify" && req.method === "POST") {
        let body: { id?: string; version?: string; signature?: string; approvers?: string[]; slot?: "A" | "B"; tolerateRt?: boolean };
        try {
          body = await req.json() as typeof body;
        } catch {
          return json({ error: "请求体不是合法 JSON" }, 400);
        }
        const version = (body.version ?? "").trim();
        if (!version) return json({ error: "需要填写固件版本号 version" }, 400);
        const slot = body.slot === "A" ? "A" : "B";
        const approvers = Array.isArray(body.approvers) ? body.approvers.map(String) : [];
        const deps = makeServiceDeps();
        const out = await verifyAndRecordRtRelease(deps, {
          id: body.id?.trim() || `fw-${Date.now().toString(36)}`,
          version,
          signature: body.signature ?? "",
          approvers,
          slot,
          program: {
            name: `rt-firmware-${version}`,
            os: "rtos",
            arch: "rad750",
            runtimeProfile: "rt-deterministic",
            ...(body.tolerateRt !== false
              ? { tolerations: [{ key: "rt-deterministic", effect: "NoExecute" }] }
              : {}),
          },
        }, caller);
        return json({ ok: out.result.approved, ...out }, out.result.approved ? 200 : 422);
      }
      if (url.pathname === "/api/models" && req.method === "GET") {
        await modelManager.probeAll().catch(() => {});
        return json({
          models: modelManager.listStatuses(),
          apiBase: `${gatewayScheme}://${reqHost}/v1`,
        });
      }
      if (url.pathname === "/api/models" && req.method === "POST") {
        let body: {
          name?: string;
          engine?: ModelEngine;
          sourceKind?: ModelSourceKind;
          sourceRef?: string;
          sourceBucket?: string;
          adapterPath?: string;
          replicas?: number;
          ctxSize?: number;
          maxTokens?: number;
          extraArgs?: string[];
          command?: string[];
          healthPath?: string;
          upstreamModel?: string;
          publicApi?: boolean;
          enabled?: boolean;
        };
        try {
          body = await req.json() as typeof body;
        } catch {
          return json({ error: "请求体不是合法 JSON" }, 400);
        }
        try {
          const name = cleanModelName(body.name ?? "");
          const engine: ModelEngine = body.engine ?? "mlx-lm";
          const sourceKind: ModelSourceKind = body.sourceKind ?? "local";
          const sourceRef = (body.sourceRef ?? "").trim();
          if (!sourceRef && engine !== "builtin-echo") {
            return json({ error: "请提供模型路径、S3DFS 键、模型名或外部上游 URL（sourceRef）" }, 400);
          }
          const nowIso = new Date().toISOString();
          const spec = await saveModelSpec(modelKv, {
            name,
            namespace: reqNs,
            engine,
            source: {
              kind: sourceKind,
              ref: sourceRef || "builtin",
              ...(body.sourceBucket?.trim() ? { bucket: body.sourceBucket.trim() } : {}),
            },
            ...(body.adapterPath?.trim() ? { adapterPath: body.adapterPath.trim() } : {}),
            replicas: Number(body.replicas ?? 1),
            ...(body.ctxSize ? { ctxSize: Number(body.ctxSize) } : {}),
            ...(body.maxTokens ? { maxTokens: Number(body.maxTokens) } : {}),
            ...(Array.isArray(body.extraArgs) ? { extraArgs: body.extraArgs.map(String) } : {}),
            ...(Array.isArray(body.command) ? { command: body.command.map(String) } : {}),
            ...(body.healthPath?.trim() ? { healthPath: body.healthPath.trim() } : {}),
            ...(body.upstreamModel?.trim() ? { upstreamModel: body.upstreamModel.trim() } : {}),
            publicApi: body.publicApi !== false,
            enabled: body.enabled !== false,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
          const status = await modelManager.deploy(spec);
          await writeAudit({
            action: "model.deploy",
            target: `model/${spec.name}`,
            ok: true,
            detail: { by: caller, engine: spec.engine, source: spec.source, replicas: spec.replicas },
          }).catch(() => {});
          return json({ ok: true, model: status, apiBase: `${gatewayScheme}://${reqHost}/v1` }, 201);
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      if (url.pathname === "/api/models/keys" && req.method === "GET") {
        return json({ keys: await listModelApiKeys(modelKv) });
      }
      if (url.pathname === "/api/models/keys" && req.method === "POST") {
        let body: { name?: string; models?: string[]; rpmLimit?: number; expiresInDays?: number };
        try {
          body = await req.json() as typeof body;
        } catch {
          return json({ error: "请求体不是合法 JSON" }, 400);
        }
        try {
          const created = await createModelApiKey(modelKv, {
            name: body.name ?? "external-client",
            namespace: reqNs,
            models: body.models,
            rpmLimit: body.rpmLimit,
            expiresInDays: body.expiresInDays,
            createdBy: caller,
          });
          await writeAudit({
            action: "model.apikey.create",
            target: `apikey/${created.key.id}`,
            ok: true,
            detail: { by: caller, name: created.key.name, models: created.key.models, rpmLimit: created.key.rpmLimit },
          }).catch(() => {});
          return json({ ok: true, ...created }, 201);
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      const modelKeyDel = url.pathname.match(/^\/api\/models\/keys\/([^/]+)$/);
      if (modelKeyDel && req.method === "DELETE") {
        const id = decodeURIComponent(modelKeyDel[1]!);
        try {
          await revokeModelApiKey(modelKv, id);
          await writeAudit({ action: "model.apikey.revoke", target: `apikey/${id}`, ok: true, detail: { by: caller } }).catch(() => {});
          return json({ ok: true, id });
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      const modelRestartMatch = url.pathname.match(/^\/api\/models\/([^/]+)\/restart$/);
      if (modelRestartMatch && req.method === "POST") {
        const name = decodeURIComponent(modelRestartMatch[1]!);
        const specs = await listModelSpecs(modelKv);
        const spec = specs.find((s) => s.name === name);
        if (!spec) return json({ error: `未找到模型 ${name}` }, 404);
        const status = await modelManager.deploy(spec);
        await writeAudit({ action: "model.restart", target: `model/${name}`, ok: true, detail: { by: caller } }).catch(() => {});
        return json({ ok: true, model: status });
      }
      const modelDelMatch = url.pathname.match(/^\/api\/models\/([^/]+)$/);
      if (modelDelMatch && req.method === "DELETE") {
        const name = decodeURIComponent(modelDelMatch[1]!);
        try {
          await modelManager.stopModel(name);
          await deleteModelSpec(modelKv, name);
          await writeAudit({ action: "model.delete", target: `model/${name}`, ok: true, detail: { by: caller } }).catch(() => {});
          return json({ ok: true, name });
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      if (url.pathname === "/api/runtime/services" && req.method === "GET") {
        await replicaRuntime.probeAll().catch(() => {});
        return json({
          services: await distributedRuntime.listClusterViews(),
          selfNodeId,
          advertiseHost,
          origin: `${gatewayScheme}://${reqHost}`,
        });
      }
      if (url.pathname === "/api/runtime/services" && req.method === "POST") {
        let body: Partial<ReplicaServiceSpec> & {
          healthPath?: string;
          artifactBucket?: string;
          artifactKey?: string;
          artifactSha256?: string;
          stateBucket?: string;
          stateKey?: string;
          stateSyncSec?: number;
        };
        try {
          body = await req.json() as typeof body;
        } catch {
          return json({ error: "请求体不是合法 JSON" }, 400);
        }
        try {
          const name = cleanRuntimeServiceName(String(body.name ?? ""));
          const nowIso = new Date().toISOString();
          const healthPath = body.health?.path ?? body.healthPath;
          const artifact = body.artifact?.key
            ? body.artifact
            : body.artifactKey?.trim()
              ? {
                  bucket: body.artifactBucket?.trim() || "files",
                  key: body.artifactKey.trim(),
                  ...(body.artifactSha256?.trim() ? { sha256: body.artifactSha256.trim() } : {}),
                }
              : undefined;
          const state = body.state?.key
            ? body.state
            : body.stateKey?.trim()
              ? {
                  bucket: body.stateBucket?.trim() || "files",
                  key: body.stateKey.trim(),
                  ...(body.stateSyncSec !== undefined ? { syncIntervalSec: Number(body.stateSyncSec) } : {}),
                }
              : undefined;
          const spec = await saveRuntimeSpec(modelKv, {
            name,
            namespace: String(body.namespace ?? reqNs).trim() || reqNs,
            ...(Array.isArray(body.command) && body.command.length ? { command: body.command.map(String) } : {}),
            ...(Array.isArray(body.upstreams) && body.upstreams.length ? { upstreams: body.upstreams.map(String) } : {}),
            ...(body.cwd ? { cwd: String(body.cwd) } : {}),
            ...(body.env && typeof body.env === "object" ? { env: body.env } : {}),
            ...(artifact ? { artifact } : {}),
            ...(state ? { state } : {}),
            replicas: Number(body.replicas ?? 1),
            ...(healthPath ? { health: { ...(body.health ?? {}), path: String(healthPath).trim() } } : body.health ? { health: body.health } : {}),
            ...(body.routePrefix ? { routePrefix: String(body.routePrefix) } : {}),
            stripPrefix: body.stripPrefix !== false,
            publicApi: body.publicApi !== false,
            enabled: body.enabled !== false,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
          await distributedRuntime.syncOnce();
          const views = await distributedRuntime.listClusterViews();
          const view = views.find((v) => v.spec.name === spec.name) ?? null;
          await writeAudit({
            action: "runtime.service.apply",
            target: `runtime/${spec.name}`,
            ok: true,
            detail: { by: caller, replicas: spec.replicas, routePrefix: view?.routePrefix, assignment: view?.assignment.byNode, artifact: artifact?.key, state: state?.key },
          }).catch(() => {});
          return json({ ok: true, service: view, endpoint: `${gatewayScheme}://${reqHost}${view?.routePrefix ?? `/svc/${spec.name}`}` }, 201);
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      const rtCheckpointMatch = url.pathname.match(/^\/api\/runtime\/services\/([^/]+)\/checkpoint$/);
      if (rtCheckpointMatch && req.method === "POST") {
        const name = decodeURIComponent(rtCheckpointMatch[1]!);
        try {
          const res = await replicaRuntime.checkpointNow(name);
          await writeAudit({ action: "runtime.service.checkpoint", target: `runtime/${name}`, ok: true, detail: { by: caller, ...res } }).catch(() => {});
          return json({ ok: true, ...res });
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      const rtScaleMatch = url.pathname.match(/^\/api\/runtime\/services\/([^/]+)\/scale$/);
      if (rtScaleMatch && req.method === "POST") {
        const name = decodeURIComponent(rtScaleMatch[1]!);
        let body: { replicas?: number };
        try {
          body = await req.json() as { replicas?: number };
        } catch {
          return json({ error: "请求体不是合法 JSON" }, 400);
        }
        try {
          const specs = await listRuntimeSpecs(modelKv);
          const found = specs.find((s) => s.name === name);
          if (!found) return json({ error: `未找到服务 ${name}` }, 404);
          const next = await saveRuntimeSpec(modelKv, {
            ...found,
            replicas: Number(body.replicas ?? 1),
            updatedAt: new Date().toISOString(),
          });
          await distributedRuntime.syncOnce();
          const views = await distributedRuntime.listClusterViews();
          const view = views.find((v) => v.spec.name === name) ?? null;
          await writeAudit({ action: "runtime.service.scale", target: `runtime/${name}`, ok: true, detail: { by: caller, replicas: next.replicas, assignment: view?.assignment.byNode } }).catch(() => {});
          return json({ ok: true, service: view });
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      const rtRolloutMatch = url.pathname.match(/^\/api\/runtime\/services\/([^/]+)\/rollout$/);
      if (rtRolloutMatch && req.method === "POST") {
        const name = decodeURIComponent(rtRolloutMatch[1]!);
        try {
          const out = await replicaRuntime.rollingRestart(name);
          await distributedRuntime.syncOnce();
          await writeAudit({ action: "runtime.service.rollout", target: `runtime/${name}`, ok: true, detail: { by: caller, replaced: out.replaced } }).catch(() => {});
          return json({ ok: true, ...out });
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 500);
        }
      }
      const rtDelMatch = url.pathname.match(/^\/api\/runtime\/services\/([^/]+)$/);
      if (rtDelMatch && req.method === "DELETE") {
        const name = decodeURIComponent(rtDelMatch[1]!);
        try {
          await deleteRuntimeSpec(modelKv, name);
          await distributedRuntime.syncOnce();
          await writeAudit({ action: "runtime.service.delete", target: `runtime/${name}`, ok: true, detail: { by: caller } }).catch(() => {});
          return json({ ok: true, name });
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      if (url.pathname === "/api/admin/users" && req.method === "GET") {
        const [names, grants] = await Promise.all([
          listUsers(env).catch(() => [] as string[]),
          listGrants(env).catch(() => []),
        ]);
        const grantMap = new Map(grants.map((g) => [g.subject, g.roles]));
        const users = names.map((name) => ({
          name,
          role: grantMap.get(name)?.[reqNs] ?? null,
          roles: grantMap.get(name) ?? {},
        }));
        return json({ namespace: reqNs, users, grants });
      }
      const adminUserRevoke = url.pathname.match(/^\/api\/admin\/users\/([^/]+)\/revoke$/);
      if (adminUserRevoke && req.method === "POST") {
        const targetName = decodeURIComponent(adminUserRevoke[1]!);
        try {
          const nextVer = await revokeUserSessions(env, targetName);
          await writeAudit({ action: "user.revoke", target: `user/${targetName}`, ok: true, detail: { by: caller, tokenVersion: nextVer } }).catch(() => {});
          return json({ ok: true, name: targetName, tokenVersion: nextVer });
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      if (url.pathname === "/api/admin/users" && req.method === "POST") {
        let body: { name?: string; password?: string; role?: string };
        try {
          body = await req.json() as { name?: string; password?: string; role?: string };
        } catch {
          return json({ error: "请求体不是合法 JSON" }, 400);
        }
        try {
          const rec = await putUser(env, body.name ?? "", body.password ?? "");
          let role: GrantRole | null = null;
          if (body.role && body.role.trim()) {
            role = parseRole(body.role.trim());
            const current = (await readGrant(env, rec.name)) ?? { subject: rec.name, roles: {} };
            current.roles[namespace] = role;
            await writeGrant(env, current);
          }
          await writeAudit({ action: "user.upsert", target: `user/${rec.name}`, ok: true, detail: { by: caller, role } }).catch(() => {});
          return json({ ok: true, name: rec.name, role });
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      const adminUserDel = url.pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
      if (adminUserDel && req.method === "DELETE") {
        const targetName = decodeURIComponent(adminUserDel[1]!);
        try {
          const clean = checkSubject(targetName);
          if (clean === caller) return json({ error: "不能删除当前正在登录的账号" }, 400);
          await deleteUser(env, clean);
          await dropGrant(env, clean).catch(() => undefined);
          await writeAudit({ action: "user.delete", target: `user/${clean}`, ok: true, detail: { by: caller } }).catch(() => {});
          return json({ ok: true, name: clean });
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      if (url.pathname === "/api/admin/grants" && req.method === "PUT") {
        let body: { subject?: string; namespace?: string; role?: string };
        try {
          body = await req.json() as { subject?: string; namespace?: string; role?: string };
        } catch {
          return json({ error: "请求体不是合法 JSON" }, 400);
        }
        try {
          const subject = checkSubject(body.subject ?? "");
          const targetNs = checkNamespace(body.namespace || reqNs);
          const rawRole = (body.role ?? "").trim();
          if (subject === caller && targetNs === namespace && rawRole !== "ops") {
            return json({ error: "不能撤销自己当前命名空间的运维权限，避免锁死控制台" }, 400);
          }
          const current = (await readGrant(env, subject)) ?? { subject, roles: {} };
          if (!rawRole) {
            delete current.roles[targetNs];
            if (Object.keys(current.roles).length) await writeGrant(env, current);
            else await dropGrant(env, subject);
          } else {
            current.roles[targetNs] = parseRole(rawRole);
            await writeGrant(env, current);
          }
          await writeAudit({ action: "grant.set", target: `grant/${subject}`, ok: true, detail: { by: caller, namespace: targetNs, role: rawRole || "none" } }).catch(() => {});
          return json({ ok: true, subject, namespace: targetNs, role: rawRole || null });
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }
      if (url.pathname === "/api/backups" && req.method === "GET") {
        const backups = await listBackups(path.join(root, "var/backup"));
        return json({ backups });
      }
      if (url.pathname === "/api/backups" && req.method === "POST") {
        const backupRoot = path.join(root, "var/backup");
        const name = new Date().toISOString().replace(/[:.]/g, "-");
        const dest = path.join(backupRoot, name);
        const manifest = await createBackup(
          dest,
          {
            scanKeys: (ns, prefix, limit) => scanRecordKeys(env, ns, prefix, limit),
            getRecord: (ns, key) => getRecord(env, ns, key),
            putRecord: (ns, key, value) => putRecord(env, ns, key, value),
            getObject: async (ns, bucket, key) => (await getFileBytes(env, ns, bucket, key))?.bytes ?? null,
            putObject: async (ns, bucket, key, body) => { await putFile(env, ns, bucket, key, body); },
          },
          { systemNamespace: systemNamespace(env), namespace },
        );
        const pruned = await pruneBackups(backupRoot, 7).catch(() => ({ kept: [], removed: [] }));
        await writeAudit({
          action: "backup.create",
          target: `backup/${name}`,
          ok: true,
          detail: { by: caller, objects: manifest.objects.length, removed: pruned.removed.length },
        }).catch(() => {});
        return json({
          ok: true,
          name,
          createdAt: manifest.createdAt,
          recordsCount: manifest.records.reduce((n, r) => n + r.count, 0),
          objectsCount: manifest.objects.length,
          removed: pruned.removed,
        });
      }
      const backupVerifyMatch = url.pathname.match(/^\/api\/backups\/([^/]+)\/verify$/);
      if (backupVerifyMatch && req.method === "POST") {
        const name = decodeURIComponent(backupVerifyMatch[1]!);
        if (!/^[A-Za-z0-9._-]{1,128}$/.test(name) || name === "." || name === "..") {
          return json({ error: "备份目录名不合法" }, 400);
        }
        try {
          const verified = await verifyBackup(path.join(root, "var/backup", name));
          await writeAudit({
            action: "backup.verify",
            target: `backup/${name}`,
            ok: true,
            detail: { by: caller, verifiedFiles: verified.verifiedFiles },
          }).catch(() => {});
          return json({ name, ...verified });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await writeAudit({ action: "backup.verify", target: `backup/${name}`, ok: false, detail: { by: caller }, error: msg }).catch(() => {});
          return json({ ok: false, name, error: msg }, 422);
        }
      }
      if (url.pathname === "/api/workers" && req.method === "GET") {
        const workers = await listWorkers(env).catch(() => []);
        const summary = summarizeWorkers(workers);
        const capacity = capacityOverview(workers);
        const host = hostResourceStats(root);
        const tlsDaysLeft = env.MOS_TLS === "1" ? certDaysLeft(env.MOS_TLS_CERT) : undefined;
        return json({
          namespace,
          workers,
          summary,
          capacity,
          host: { ...host, tlsDaysLeft },
        });
      }
      const workerDrainMatch = url.pathname.match(/^\/api\/workers\/([^/]+)\/drain$/);
      if (workerDrainMatch && (req.method === "POST" || req.method === "DELETE")) {
        const id = decodeURIComponent(workerDrainMatch[1]!);
        if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) return json({ error: "工人编号不合法" }, 400);
        const drain = req.method === "POST";
        const res = await mosFetch(env, `${serviceOrigin(env, "stardust")}/v1/workers/${encodeURIComponent(id)}/drain`, {
          method: drain ? "POST" : "DELETE",
          headers: { authorization: `Bearer ${env.STARDUST_TOKEN ?? ""}` },
          signal: AbortSignal.timeout(5000),
        });
        const text = await res.text().catch(() => "");
        await writeAudit({
          action: drain ? "worker.drain" : "worker.undrain",
          target: `worker/${id}`,
          ok: res.ok,
          detail: { by: caller },
          ...(res.ok ? {} : { error: text.slice(0, 300) || `HTTP ${res.status}` }),
        }).catch(() => {});
        if (!res.ok) return json({ error: text || `HTTP ${res.status}` }, res.status);
        invalidateTasksCache();
        return json({ ok: true, id, drain });
      }
      if (url.pathname === "/api/tasks" && req.method === "GET") {
        return json(await buildTasks(reqHost));
      }
      if (url.pathname === "/api/verify" && req.method === "POST") {
        const body = await req.json() as { id?: string };
        if (!body.id) return json({ error: "需要 id" }, 400);
        cargoCache.delete(body.id);
        invalidateTasksCache();
        const result = await callOperate({ op: "verify", id: body.id }, caller);
        return json(result.body, result.status);
      }
      if (url.pathname === "/api/rollout/node" && req.method === "POST") {
        const body = await req.json() as { action?: string; nodeId?: string; ref?: string };
        // 这里能排空、换代码、重启：只接受节点令牌，或开了授权且上面已核过运维角色的调用。
        if (!nodeCall && !authzEnabled(env)) {
          return json({ ok: false, error: "滚动升级接口需要节点令牌（x-mos-node-token）或开启 MOS_AUTHZ 后的运维角色" }, 403);
        }
        const targetId = body.nodeId || env.MOS_NODE_ID || env.STARDUST_WORKER_ID || hostname().split(".")[0] || "local";
        const stardustToken = env.STARDUST_TOKEN ?? "";
        if (body.action === "drain" || body.action === "undrain") {
          const res = await mosFetch(env, `${serviceOrigin(env, "stardust")}/v1/workers/${encodeURIComponent(targetId)}/drain`, {
            method: body.action === "drain" ? "POST" : "DELETE",
            headers: { authorization: `Bearer ${stardustToken}` },
          });
          if (!res.ok) return json({ ok: false, error: await res.text() }, res.status);
          return json({ ok: true, nodeId: targetId, action: body.action });
        }
        if (body.action === "idle") {
          const workers = await listWorkers(env);
          const me = workers.find((row) => row.id === targetId);
          return json({ ok: true, nodeId: targetId, active: me?.active ?? 0 });
        }
        if (body.action === "verify") {
          const check = Bun.spawnSync(["bun", "scripts/task-storage-run.ts"], { cwd: root });
          return json({
            ok: check.exitCode === 0,
            nodeId: targetId,
            output: check.stdout.toString(),
            error: check.stderr.toString(),
          }, check.exitCode === 0 ? 200 : 500);
        }
        if (body.action === "upgrade" || body.action === "rollback") {
          const ref = typeof (body as { ref?: unknown }).ref === "string" ? (body as { ref: string }).ref.trim() : "";
          if (body.action === "upgrade" && !/^[A-Za-z0-9._/-]{1,200}$/.test(ref)) {
            return json({ ok: false, error: "upgrade 需要合法的 ref" }, 400);
          }
          const args = body.action === "upgrade" ? ["upgrade", ref] : ["rollback"];
          const proc = Bun.spawn(["sh", "scripts/mos-node-upgrade.sh", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
          const [out, err, code] = await Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
            proc.exited,
          ]);
          await operator.audit({
            action: `rollout.node.${body.action}`,
            target: `node/${targetId}`,
            ok: code === 0,
            detail: { ref: ref || undefined, by: caller },
            ...(code === 0 ? {} : { error: err.trim().slice(-500) }),
          });
          // 代码已经换了：由 systemd 托管时回完话就退出，让 Restart=always 用新代码重拉网关。
          if (code === 0 && process.env.INVOCATION_ID) setTimeout(() => process.exit(0), 1500);
          return json({ ok: code === 0, nodeId: targetId, action: body.action, output: out.slice(-2000), error: err.slice(-2000) }, code === 0 ? 200 : 500);
        }
        return json({ error: "不支持的 rollout action" }, 400);
      }
      if (url.pathname === "/api/submit-batch" && req.method === "POST") {
        let jobs;
        try {
          const body = await req.json() as { jobs?: unknown } | null;
          jobs = parseBatchJobs(body?.jobs);
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 400);
        }
        const slot = limiter.take(gatewayCaller(req.headers, srv.requestIP(req)?.address), jobs.length);
        if (!slot.ok) return tooBusy(slot.reason, slot.retryAfterSec);
        try {
          const result = await callOperate({ op: "submit-batch", jobs }, caller);
          invalidateTasksCache();
          return json(result.body, result.status);
        } finally {
          slot.release();
        }
      }
      if (url.pathname === "/api/submit" && req.method === "POST") {
        const body = await req.json() as { program?: string; idempotencyKey?: string; inputs?: FileRef[]; files?: FileRef[]; wait?: boolean };
        if (!body.program) return json({ error: "需要 program" }, 400);
        const slot = limiter.take(gatewayCaller(req.headers, srv.requestIP(req)?.address), 1);
        if (!slot.ok) return tooBusy(slot.reason, slot.retryAfterSec);
        const result = await submitProgram(body.program, { ...body, caller }).finally(slot.release);
        invalidateTasksCache();
        if (result.ok && result.body && typeof result.body === "object" && result.body !== null) {
          const payload = result.body as { ui?: { kind?: string; url?: string; note?: string } };
          if (payload.ui) payload.ui = publicUi(payload.ui, reqHost);
        }
        return json(result.body, result.status);
      }
      if (url.pathname === "/api/run-command" && req.method === "POST") {
        let body: { shell?: string; name?: string; memoryMaxMb?: number; timeoutSec?: number; cpu?: number };
        try {
          body = await req.json() as { shell?: string; name?: string; memoryMaxMb?: number; timeoutSec?: number; cpu?: number };
        } catch {
          return json({ error: "请求体不是合法 JSON" }, 400);
        }
        const shell = (body?.shell ?? "").trim();
        if (!shell || shell.length > 8192) return json({ error: "shell 命令不能为空且不超过 8192 字符" }, 400);
        const slot = limiter.take(gatewayCaller(req.headers, srv.requestIP(req)?.address), 1);
        if (!slot.ok) return tooBusy(slot.reason, slot.retryAfterSec);
        try {
          const timeoutSec = Math.max(5, Math.min(3600, Number(body.timeoutSec) || 60));
          const memoryMaxMb = body.memoryMaxMb != null && Number(body.memoryMaxMb) > 0
            ? Math.max(32, Math.min(65536, Math.round(Number(body.memoryMaxMb))))
            : 256;
          const cpu = body.cpu != null && Number(body.cpu) > 0 ? Math.min(64, Number(body.cpu)) : undefined;
          const labelName = (body.name ?? "quick-run").trim().slice(0, 64) || "quick-run";
          const idem = `quick:${caller}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;
          const created = await submitTask(env, reqNs, {
            idempotencyKey: idem,
            shell,
            timeoutSec,
            memoryMaxMb,
            caller,
            ...(cpu ? { env: { MOS_CPU: String(cpu) } } : {}),
          });
          const jobId = created.job?.id;
          if (jobId) {
            const rec = buildTaskRecord({
              id: jobId,
              program: labelName,
              namespace: reqNs,
              caller,
              outputs: jobOutputKeys(reqNs, jobId),
            });
            await putRecord(env, reqNs, `task/${jobId}`, JSON.stringify(rec)).catch(() => {});
          }
          await writeAudit({
            action: "task.quick-run",
            target: `task/${jobId || "unknown"}`,
            ok: true,
            detail: { by: caller, name: labelName, memoryMaxMb, timeoutSec },
          }).catch(() => {});
          invalidateTasksCache();
          return json({ ok: true, job: created.job, created: created.created });
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 502);
        } finally {
          slot.release();
        }
      }
      if (url.pathname === "/api/files/list" && req.method === "GET") {
        const bucket = url.searchParams.get("bucket") || "files";
        const prefix = url.searchParams.get("prefix") || "";
        try {
          const files = await listFiles(env, bucket === "stardust" ? "" : reqNs, bucket, prefix, 200);
          return json({ namespace: reqNs, bucket, files });
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 502);
        }
      }
      if (url.pathname === "/api/files" && req.method === "DELETE") {
        const bucket = url.searchParams.get("bucket") || "files";
        const key = url.searchParams.get("key") || "";
        if (!key || key.includes("..")) return json({ error: "需要合法 key" }, 400);
        try {
          const deleted = await deleteFile(env, bucket === "stardust" ? "" : reqNs, bucket, key);
          await writeAudit({ action: "file.delete", target: `${bucket}/${key}`, ok: true, detail: { by: caller, namespace: reqNs } }).catch(() => {});
          return json({ ok: true, deleted, bucket, key });
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 502);
        }
      }
      if (url.pathname === "/api/files" && req.method === "GET") {
        return json({ namespace, uploads: recentUploads });
      }
      if (url.pathname === "/api/files" && req.method === "POST") {
        try {
          const contentType = req.headers.get("content-type") || "";
          if (contentType.includes("multipart/form-data")) {
            const form = await req.formData();
            const file = form.get("file");
            if (!file || typeof file === "string") {
              return json({ error: "需要 file 字段" }, 400);
            }
            const bytes = new Uint8Array(await file.arrayBuffer());
            const uploaded = await uploadBytes(file.name || "upload.bin", bytes, file.type || undefined);
            return json(uploaded);
          }
          const body = await req.json() as { filename?: string; content?: string; encoding?: string; mime?: string };
          if (typeof body.content !== "string") return json({ error: "需要 content" }, 400);
          const bytes = body.encoding === "base64"
            ? Uint8Array.from(Buffer.from(body.content, "base64"))
            : new TextEncoder().encode(body.content);
          const uploaded = await uploadBytes(body.filename || "upload.txt", bytes, body.mime);
          return json(uploaded);
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 502);
        }
      }
      if (url.pathname === "/api/artifacts" && req.method === "GET") {
        const bucket = url.searchParams.get("bucket") || "stardust";
        const key = url.searchParams.get("key") || "";
        const jobId = url.searchParams.get("job") || "";
        const kind = url.searchParams.get("kind") === "log" ? "log" : "result";
        if ((!key || key.includes("..")) && !jobId) {
          return json({ error: "需要 key 或 job" }, 400);
        }
        try {
          if (jobId) {
            const rec = await readTaskRecord(jobId);
            const got = await readOutputText(jobId, kind, rec);
            const ref = kind === "log"
              ? (rec?.outputs?.log ? { bucket: rec.outputs.bucket, key: rec.outputs.log } : null)
              : (rec?.outputs?.result ? { bucket: rec.outputs.bucket, key: rec.outputs.result } : null);
            const [logSide, businessFiles] = kind === "result"
              ? await Promise.all([
                got.text ? Promise.resolve({ text: "" } as OutputRead) : readOutputText(jobId, "log", rec),
                readBusinessFiles(rec),
              ])
              : [{ text: "" } as OutputRead, [] as Awaited<ReturnType<typeof readBusinessFiles>>];
            return json({
              kind,
              job: jobId,
              bucket: ref?.bucket || bucket,
              key: ref?.key || key,
              text: got.text,
              empty: !got.text,
              source: got.source,
              reason: got.reason,
              logText: kind === "result" && !got.text ? logSide.text : undefined,
              files: kind === "result" ? businessFiles : undefined,
            });
          }
          const body = await getFile(env, fileNs(bucket), bucket, key);
          if (body == null) {
            return json({
              kind,
              bucket,
              key,
              text: "",
              empty: true,
              source: "none",
              reason: "object_missing",
            });
          }
          return json({
            kind,
            bucket,
            key,
            text: body,
            empty: !body,
            source: "fs",
            reason: body ? "ok" : "empty",
          });
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 502);
        }
      }
      if (url.pathname === "/api/files/raw" && req.method === "GET") {
        const bucket = url.searchParams.get("bucket") || "files";
        const key = url.searchParams.get("key") || "";
        const hint = url.searchParams.get("mime") || "";
        if (!key || key.includes("..")) return json({ error: "需要合法 key" }, 400);
        try {
          const got = await getFileBytes(env, namespace, bucket, key);
          if (!got) return json({ error: "没有这个文件" }, 404);
          const contentType = (hint && /^[\w.+/-]+$/.test(hint) ? hint : got.contentType) || "application/octet-stream";
          return new Response(got.bytes, {
            headers: {
              "content-type": contentType,
              "access-control-allow-origin": "*",
              "cache-control": "private, max-age=60",
            },
          });
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 502);
        }
      }
      if (url.pathname === "/api/neo/chat" && req.method === "POST") {
        try {
          const body = await req.json() as {
            message?: string;
            session?: string;
            attachments?: NeoAttachment[];
            speak?: boolean;
          };
          const attachments = Array.isArray(body.attachments) ? body.attachments : [];
          if (!body.message?.trim() && !attachments.length) {
            return json({ error: "需要 message 或 attachments" }, 400);
          }
          const replied = await askNeo(body.message || "", body.session || "cockpit", attachments);
          return json(replied);
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : String(err) }, 502);
        }
      }

      const taskMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)(?:\/(rerun|log|result))?$/);
      if (taskMatch) {
        const id = decodeURIComponent(taskMatch[1]!);
        const action = taskMatch[2];

        if (action === "log" && req.method === "GET") {
          try {
            return json({ id, text: await getTaskLog(env, id) });
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : String(err) }, 404);
          }
        }
        if (action === "result" && req.method === "GET") {
          try {
            return json({ id, text: await getTaskResult(env, id) });
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : String(err) }, 404);
          }
        }

        if (action === "rerun" && req.method === "POST") {
          const detail = await enrichTask(id, {}, reqHost);
          if (!detail.programPath) {
            return json({ error: `任务 ${id} 没有可重跑的程序清单` }, 400);
          }
          const result = await submitProgram(detail.programPath, {
            idempotencyKey: `rerun:${id}:${Date.now().toString(36)}`,
            inputs: detail.inputs,
            files: detail.files,
            caller,
          });
          invalidateTasksCache();
          if (result.ok && result.body && typeof result.body === "object" && result.body !== null) {
            const payload = result.body as { ui?: { kind?: string; url?: string; note?: string } };
            if (payload.ui) payload.ui = publicUi(payload.ui, reqHost);
          }
          return json({ ...result.body as object, rerunOf: id }, result.status);
        }

        if (req.method === "GET") {
          return json(await getTaskDetail(id, reqHost));
        }
        if (req.method === "PUT") {
          const body = await req.json() as {
            program?: string;
            node?: string;
            waiting?: boolean;
            note?: string;
          };
          try {
            const next = await updateTask(id, body);
            return json({ id, record: next });
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : String(err) }, 404);
          }
        }
        if (req.method === "DELETE") {
          return json(await deleteTask(id, caller));
        }
      }

      if (url.pathname.startsWith("/proxy/http/")) {
        const rest = url.pathname.slice("/proxy/http/".length);
        const slash = rest.indexOf("/");
        const targetPort = slash < 0 ? rest : rest.slice(0, slash);
        const targetPath = slash < 0 ? "/" : rest.slice(slash);
        const decision = proxyTargetAllowed(targetPort, env);
        if (!decision.ok) {
          await operator.audit({ action: "gateway.proxy", target: `port/${targetPort}`, ok: false, error: decision.reason });
          return json({ error: decision.reason }, decision.status);
        }
        if (req.method !== "GET" && req.method !== "HEAD") return json({ error: "代理只转发 GET" }, 405);
        if (targetPath.includes("..")) return json({ error: "路径不合法" }, 400);
        // GUI 入口页是本机明文页。用普通 fetch，不带本机节点证书，免得借网关身份通过双向 TLS。
        const target = `http://127.0.0.1:${decision.port}${targetPath}${url.search}`;
        const upstream = await fetch(target, { method: req.method, redirect: "manual", signal: AbortSignal.timeout(5000) });
        const headers = new Headers(upstream.headers);
        headers.delete("set-cookie");
        return new Response(upstream.body, { status: upstream.status, headers });
      }
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "")) {
        const host = reqHost.split(":")[0] || "127.0.0.1";
        return json({
          service: "mos-gateway",
          namespace,
          console: `http://${host}:${webPort}/console`,
          api: `${gatewayScheme}://${host}:${port}/api/status`,
        });
      }
      return json({ error: "没有这条路" }, 404);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : String(err) }, err instanceof GrantDenied ? 403 : 500);
    }
    })());
  },
});

const lans = lanAddresses();
console.log(`Mos API 网关 ${gatewayScheme}://127.0.0.1:${server.port}/`);
console.log(`控制台 http://127.0.0.1:${webPort}/console （sh scripts/mos-cockpit.sh）`);
for (const ip of lans) {
  console.log(`局域网控制台 http://${ip}:${webPort}/console`);
}
console.log(`命名空间 ${namespace}`);
if (gatewayToken) console.log("网关令牌已开启。探活 GET /health 与 GET /api/status 仍开放");
else console.log("未设置 MOS_GATEWAY_TOKEN，网关不校验。生产要填上");

let shuttingDown = false;
function gracefulShutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  serviceReconciler.stop();
  console.log(`收到 ${signal}，正在优雅停止托管模型与在途请求…`);
  const forceTimer = setTimeout(() => process.exit(0), 5000);
  forceTimer.unref();
  Promise.allSettled([
    distributedRuntime.stop().then(() => replicaRuntime.stopAll()),
    modelManager.stopAll(),
    Promise.resolve(server.stop(false)),
  ]).finally(() => process.exit(0));
}
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
