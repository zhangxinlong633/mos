// 手机驾驶台网关：静态页 + 聚合 API，避免浏览器直连四分部 CORS。
import { hostname, loadavg, networkInterfaces } from "node:os";
import path from "node:path";
import {
  cancelTask,
  deleteRecord,
  getFile,
  getFileBytes,
  getRecord,
  getTask,
  getTaskLog,
  getTaskResult,
  listTasks,
  openClient,
  putFile,
  putRecord,
  s3dfsHealth,
  scanRecordKeys,
} from "../src/client.ts";
import { submitGuiLocal } from "../src/gui/submit.ts";
import { wantGui, type Program } from "../src/place.ts";
import { cargoLine } from "../src/status-view.ts";
import type { FileRef, TaskRecord } from "../src/task-record.ts";

const root = path.resolve(import.meta.dir, "..");
const staticDir = path.join(root, "clients/mobile");
const port = Number(process.env.CLIENT_PORT ?? "9780");
const { env, namespace } = await openClient(root);
const neoBin = path.join(root, "deps/neoagent/neo");
const neoConfig = (await Bun.file(path.join(root, ".neo/config.json5")).exists())
  ? path.join(root, ".neo/config.json5")
  : path.join(root, "config/config.json5");
const recentUploads: { bucket: string; key: string; bytes: number; at: string; mime?: string; name?: string }[] = [];
const gatewayStartedAt = Date.now();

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
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(2000) });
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

async function cargoOf(rec: TaskRecord | null): Promise<{
  record: boolean;
  result: boolean;
  files: number;
  filesOk: number;
  phrase: string;
}> {
  if (!rec) {
    return { record: false, result: false, files: 0, filesOk: 0, phrase: cargoLine({ record: false, result: false, files: 0, filesOk: 0 }) };
  }
  let resultOk = false;
  if (rec.outputs?.bucket && rec.outputs.result) {
    if (rec.outputs.result.startsWith("gui/")) {
      resultOk = true;
    } else {
      const body = await getFile(env, fileNs(rec.outputs.bucket), rec.outputs.bucket, rec.outputs.result);
      resultOk = hasPayload(body);
    }
  }
  const fileRefs = Array.isArray(rec.files) ? rec.files : [];
  let filesOk = 0;
  for (const ref of fileRefs) {
    const body = await getFile(env, fileNs(ref.bucket), ref.bucket, ref.key);
    if (hasPayload(body)) filesOk += 1;
  }
  const phrase = cargoLine({
    record: true,
    result: resultOk,
    files: fileRefs.length,
    filesOk,
  });
  return {
    record: true,
    result: resultOk,
    files: fileRefs.length,
    filesOk,
    phrase,
  };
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

async function buildStorage() {
  const record = await probe(`http://127.0.0.1:${env.RECORD_PORT ?? "9820"}/_dleveldb/chord/ping`);
  const disk = await s3dfsHealth(env);
  const body = (disk.body && typeof disk.body === "object") ? disk.body as Record<string, unknown> : {};
  const lost = Number(body.lost ?? 0);
  const liveBlocks = Number(body.liveBlocks ?? 0);
  const dataReplicas = Number(body.dataReplicas ?? 0);
  let taskRecords = 0;
  try {
    taskRecords = (await scanRecordKeys(env, namespace, "task/", 200)).length;
  } catch {
    taskRecords = 0;
  }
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

async function buildStatus() {
  const record = await probe(`http://127.0.0.1:${env.RECORD_PORT ?? "9820"}/_dleveldb/chord/ping`);
  const disk = await s3dfsHealth(env);
  const task = await probe(`http://127.0.0.1:${env.STARDUST_API_PORT ?? "9740"}/health`);
  const queue = await probe(`http://127.0.0.1:${env.STARDUST_QUEUE_PORT ?? "9750"}/`);
  const taskReady = task.ok && queue.reach;
  const token = env.STARDUST_TOKEN ?? "";

  let alive = 0;
  let queued = 0;
  let running = 0;
  let succeeded = 0;
  let failed = 0;
  if (taskReady) {
    try {
      const res = await fetch(`http://127.0.0.1:${env.STARDUST_API_PORT}/v1/overview`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const overview = await res.json() as {
          workers?: { alive?: number };
          counts?: Record<string, number>;
        };
        alive = Number(overview.workers?.alive ?? 0);
        queued = Number(overview.counts?.queued ?? 0);
        running = Number(overview.counts?.running ?? 0);
        succeeded = Number(overview.counts?.succeeded ?? 0);
        failed = Number(overview.counts?.failed ?? 0);
      }
    } catch {
      // 统计可选
    }
  }

  const diskProbe = await probe(`http://127.0.0.1:${env.S3DFS_API_PORT ?? "9000"}/_s3dfs/health`);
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
  const taskCounts = await taskSummaryCounts();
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
    storage: await buildStorage(),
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
  const status = base.status ?? base.job?.status ?? (rec?.waiting ? "queued" : rec ? "succeeded" : undefined);
  const cargo = await cargoOf(rec);
  const canViewResult = Boolean(
    !id.startsWith("gui_")
    && (cargo.result || Boolean(base.job)),
  );
  return {
    id,
    status,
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
    runtime: runtimeFromJob(base.job, status),
  };
}

async function buildTasks(reqHost: string) {
  const listed = await listTasks(env, namespace) as { jobs?: JobRow[] };
  const jobs = listed.jobs ?? [];
  const byId = new Map<string, TaskView>();

  for (const job of jobs.slice(0, 40)) {
    const id = job.id ?? "";
    if (!id) continue;
    const program = typeof job.program === "string"
      ? job.program
      : job.program && typeof job.program === "object"
        ? (job.program.name ?? "")
        : "";
    byId.set(id, await enrichTask(id, {
      status: job.status,
      program: program || undefined,
      source: "stardust",
      job,
    }, reqHost));
  }

  try {
    const keys = await scanRecordKeys(env, namespace, "task/", 60);
    for (const key of keys) {
      const id = key.startsWith("task/") ? key.slice("task/".length) : key;
      if (!id || byId.has(id)) continue;
      byId.set(id, await enrichTask(id, { source: "record" }, reqHost));
    }
  } catch {
    // 扫记录失败时仍返回 stardust 列表
  }

  return { jobs: [...byId.values()].slice(0, 40), namespace };
}

async function submitProgram(
  programPath: string,
  opts?: { idempotencyKey?: string; inputs?: FileRef[]; files?: FileRef[] },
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
      return { ok: false, status: 502, body: { error: err instanceof Error ? err.message : String(err) } };
    }
  }

  const proc = Bun.spawn(["bun", path.join(root, "src/operate.ts")], {
    cwd: root,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  proc.stdin.write(JSON.stringify({
    op: "submit",
    program: programPath,
    idempotencyKey: opts?.idempotencyKey,
    inputs: opts?.inputs,
    files: opts?.files,
  }));
  proc.stdin.end();
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const code = await proc.exited;
  const text = (stdout || stderr).trim();
  if (code !== 0) {
    return { ok: false, status: 502, body: { error: text || `operate 退出码 ${code}` } };
  }
  try {
    return { ok: true, status: 200, body: JSON.parse(text) };
  } catch {
    return { ok: true, status: 200, body: { message: text } };
  }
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

async function deleteTask(id: string) {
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

async function askNeo(
  message: string,
  session = "cockpit",
  attachments: NeoAttachment[] = [],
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
  const text = enrichNeoMessage(message, attachments).trim();
  if (!text) throw new Error("需要说一句话，或附上图片/音视频。");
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
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  clearTimeout(timer);
  const code = await proc.exited;
  const out = stdout.trim();
  if (code !== 0) {
    throw new Error((stderr || out || `neo 退出码 ${code}`).trim());
  }
  try {
    const body = JSON.parse(out) as {
      choices?: { message?: { content?: string } }[];
      neo?: { session?: string; role?: string; tools?: string[] };
    };
    const reply = body.choices?.[0]?.message?.content?.trim() || out;
    return {
      reply,
      session: body.neo?.session || sid,
      role: body.neo?.role,
      tools: body.neo?.tools,
      raw: body,
      attachments,
    };
  } catch {
    return { reply: out || "(没有回复)", session: sid, attachments };
  }
}

async function serveMobileApp(): Promise<Response> {
  const entry = path.join(staticDir, "app.ts");
  if (!(await Bun.file(entry).exists())) {
    return new Response("没有 app.ts", { status: 404 });
  }
  const built = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "esm",
    minify: false,
  });
  if (!built.success) {
    const msg = built.logs.map((line) => String(line)).join("\n") || "app.ts 编译失败";
    return new Response(msg, {
      status: 500,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  const out = built.outputs[0];
  const js = out ? await out.text() : "";
  return new Response(js, {
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

async function serveStatic(urlPath: string): Promise<Response> {
  let rel = decodeURIComponent(urlPath);
  if (rel === "/" || rel === "") rel = "/index.html";
  if (rel.includes("..")) return new Response("禁止", { status: 400 });
  // 浏览器不能直接跑 TS：把驾驶台 app.ts 转译成 JS 模块再下发。
  if (rel === "/app.ts" || rel === "/app.js") {
    return await serveMobileApp();
  }
  const file = Bun.file(path.join(staticDir, rel));
  if (!(await file.exists())) return new Response("没有这一页", { status: 404 });
  return new Response(file);
}

const server = Bun.serve({
  hostname: "0.0.0.0",
  port,
  async fetch(req) {
    const url = new URL(req.url);
    const reqHost = req.headers.get("host") || `127.0.0.1:${port}`;

    if (req.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
          "access-control-allow-headers": "content-type,authorization",
        },
      });
    }

    try {
      if (url.pathname === "/api/status") {
        return json(await buildStatus());
      }
      if (url.pathname === "/api/storage") {
        return json(await buildStorage());
      }
      if (url.pathname === "/api/tasks" && req.method === "GET") {
        return json(await buildTasks(reqHost));
      }
      if (url.pathname === "/api/submit" && req.method === "POST") {
        const body = await req.json() as { program?: string; idempotencyKey?: string; inputs?: FileRef[]; files?: FileRef[] };
        if (!body.program) return json({ error: "需要 program" }, 400);
        const result = await submitProgram(body.program, body);
        if (result.ok && result.body && typeof result.body === "object" && result.body !== null) {
          const payload = result.body as { ui?: { kind?: string; url?: string; note?: string } };
          if (payload.ui) payload.ui = publicUi(payload.ui, reqHost);
        }
        return json(result.body, result.status);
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
          });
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
          return json(await deleteTask(id));
        }
      }

      if (url.pathname.startsWith("/proxy/http/")) {
        const rest = url.pathname.slice("/proxy/http/".length);
        const slash = rest.indexOf("/");
        const targetPort = slash < 0 ? rest : rest.slice(0, slash);
        const targetPath = slash < 0 ? "/" : rest.slice(slash);
        if (!/^\d+$/.test(targetPort)) return json({ error: "端口不合法" }, 400);
        const target = `http://127.0.0.1:${targetPort}${targetPath}${url.search}`;
        const upstream = await fetch(target, { signal: AbortSignal.timeout(5000) });
        const headers = new Headers(upstream.headers);
        headers.set("access-control-allow-origin", "*");
        return new Response(upstream.body, { status: upstream.status, headers });
      }
      if (req.method === "GET") {
        return await serveStatic(url.pathname);
      }
      return json({ error: "没有这条路" }, 404);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  },
});

const lans = lanAddresses();
console.log(`Mos 客户端网关 http://127.0.0.1:${server.port}/`);
for (const ip of lans) {
  console.log(`手机同一局域网打开 http://${ip}:${server.port}/`);
}
console.log(`命名空间 ${namespace} · 静态页 ${staticDir}`);
