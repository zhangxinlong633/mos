// Neo Agent 运营入口：提交、查看、列出、取消任务。任务在 stardust，并带上 Mos 的命名空间。
import path from "node:path";
import os from "node:os";
import { readFile } from "node:fs/promises";
import {
  cancelTask,
  getFile,
  getRecord,
  getTask,
  listTasks,
  openClient,
  putFile,
  putRecord,
  s3dfsHealth,
  submitTask,
  waitTask,
} from "./client.ts";
import { buildAuditEntry, auditKey } from "./audit.ts";
import { detectGuiCapability } from "./gui/capability.ts";
import { submitGuiLocal } from "./gui/submit.ts";
import { businessIdempotencyKey } from "./idempotency.ts";
import { s3Credentials } from "./s3-sign.ts";
import { buildNodeIdentity, nodeIdentityKey } from "./node-identity.ts";
import {
  explain,
  hostOs,
  select,
  wantGui,
  type Node,
  type Program,
} from "./place.ts";
import { s3dfsReadyMessage } from "./ready.ts";
import {
  buildTaskRecord,
  inferState,
  isVerified,
  jobOutputKeys,
  transitionTaskRecord,
  withCompletion,
  type FileRef,
  type TaskRecord,
} from "./task-record.ts";
import { verifyCompletion, type MosTaskState } from "./task-state.ts";
import { formatTaskListSummary } from "./task-list-view.ts";
import { remoteFileEnv } from "./work-files.ts";

const root = import.meta.dir + "/..";
const { env, namespace } = await openClient(root);

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of Bun.stdin.stream()) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

type Request = {
  op?: string;
  program?: string;
  id?: string;
  path?: string;
  inputs?: FileRef[];
  files?: FileRef[];
  idempotencyKey?: string;
  wait?: boolean;
  /** 驾驶台：无 url 也挂浏览器入口页。 */
  uiPortal?: boolean;
  /** 入口页挂住秒数。 */
  uiHoldSec?: number;
  format?: "json" | "summary";
};

const raw = ((await readStdin()).trim() || process.env.NEO_TOOL_ARGS || "").trim();
const req = (raw ? JSON.parse(raw) : {}) as Request;

function knownNodes(): Node[] {
  const local: Node = {
    id: "local",
    os: hostOs(),
    arch: process.arch,
    wasm: env.WASM === "1",
    gui: detectGuiCapability(),
  };
  const extra = (env.MOS_NODES ?? "").split(",").map((item) => item.trim()).filter(Boolean).map((item) => {
    const eq = item.indexOf("=");
    const id = eq < 0 ? item : item.slice(0, eq);
    const spec = eq < 0 ? "" : item.slice(eq + 1);
    const [os, arch] = spec.split("/");
    return { id, os: os || "linux", arch: arch || "any", wasm: false };
  });
  return [local, ...extra];
}

async function requireStorage(): Promise<void> {
  const health = await s3dfsHealth(env);
  if (!health.ok) throw new Error(s3dfsReadyMessage(false));
}

/** 统一审计：管理动作留痕在命名空间里，失败也不吞。 */
let auditSeq = 0;

async function writeAudit(input: {
  action: string;
  target: string;
  ok: boolean;
  detail?: Record<string, unknown>;
  error?: string;
}): Promise<void> {
  const now = Date.now();
  auditSeq += 1;
  const entry = buildAuditEntry({
    actor: process.env.MOS_ACTOR || "neo",
    action: input.action,
    target: input.target,
    ok: input.ok,
    namespace,
    now,
    ...(input.detail ? { detail: input.detail } : {}),
    ...(input.error ? { error: input.error } : {}),
  });
  try {
    await putRecord(env, namespace, auditKey({ now, seq: auditSeq }), JSON.stringify(entry));
  } catch {
    // 审计写不进不该拦住业务，但也不假装写过。
  }
}

/** 本节点身份：系统、CPU、能力、心跳，写进 node/<id>。 */
async function publishLocalIdentity(): Promise<void> {
  const gui = detectGuiCapability();
  const identity = buildNodeIdentity({
    nodeId: "local",
    os: hostOs(),
    arch: process.arch,
    hostname: os.hostname(),
    capabilities: { wasm: env.WASM === "1", gui },
  });
  await putRecord(env, namespace, nodeIdentityKey("local"), JSON.stringify(identity));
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

async function saveTaskRecord(record: TaskRecord): Promise<void> {
  await putRecord(env, namespace, `task/${record.id}`, JSON.stringify(record));
}

/**
 * 把记录推进到目标状态；非法流转保持原样并返回 false，
 * 所以已经失败的任务不会被晚到的成功写成已完成。
 */
async function moveTask(
  record: TaskRecord,
  to: MosTaskState,
  opts: { lastError?: string } = {},
): Promise<boolean> {
  const next = transitionTaskRecord(record, to, opts);
  if (!next) return false;
  await saveTaskRecord(next);
  return true;
}

/**
 * 核实结果是否真的落地：退出码 0、结果对象非空、业务文件都在。
 * 不满足就留在 verifying，并写清缺什么。
 */
async function settleTask(record: TaskRecord, job: {
  status?: string;
  exitCode?: number | null;
}): Promise<TaskRecord> {
  const state = inferState(record);
  if (state === "failed" || state === "cancelled" || state === "rejected") {
    return record;
  }
  if (state !== "verifying") {
    const folded = transitionTaskRecord(record, "verifying");
    if (!folded) return record;
    record = folded;
  }
  const bucket = record.outputs.bucket;
  const fileNs = bucket === "stardust" ? "" : namespace;
  const resultKey = record.outputs.result ?? "";
  let resultBytes = 0;
  if (resultKey && !resultKey.startsWith("gui/")) {
    try {
      const body = await getFile(env, fileNs, bucket, resultKey);
      resultBytes = body ? Buffer.byteLength(body) : 0;
    } catch {
      resultBytes = 0;
    }
  }
  let filesPresent = 0;
  for (const ref of record.files) {
    try {
      const body = await getFile(env, ref.bucket === "stardust" ? "" : namespace, ref.bucket, ref.key);
      if (body && body.length > 0) filesPresent += 1;
    } catch {
      // 读不到就是没齐
    }
  }
  const verdict = verifyCompletion({
    exitCode: job.exitCode ?? null,
    resultPresent: resultBytes > 0 || resultKey.startsWith("gui/"),
    resultBytes: resultBytes || (resultKey.startsWith("gui/") ? 1 : 0),
    filesExpected: record.files.length,
    filesPresent,
  });
  const settled = withCompletion(record, {
    exitCode: job.exitCode ?? null,
    verdict,
    resultBytes,
  });
  await saveTaskRecord(settled);
  return settled;
}

function parseRefs(value: unknown, label: string): FileRef[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${label} 要是数组。`);
  return value.map((item, index) => {
    if (!item || typeof item !== "object") throw new Error(`${label}[${index}] 不合法。`);
    const ref = item as FileRef;
    if (typeof ref.bucket !== "string" || typeof ref.key !== "string") {
      throw new Error(`${label}[${index}] 需要 bucket 和 key。`);
    }
    return { bucket: ref.bucket, key: ref.key };
  });
}

const op = req.op ?? "list";

async function runList(): Promise<void> {
  const listed = await listTasks(env, namespace) as {
    jobs?: Record<string, unknown>[];
    [k: string]: unknown;
  };
  const wantJson = req.format === "json" || process.env.MOS_OPERATE_JSON === "1";
  const jobs = Array.isArray(listed.jobs) ? listed.jobs : [];
  // stardust 的 status 只是进程退出码的意思；对外一律用统一状态 + 是否核实。
  const enriched = await Promise.all(jobs.slice(0, 20).map(async (job) => {
    const id = String(job.id ?? "");
    if (!id) return job;
    const record = await readTaskRecord(id).catch(() => null);
    if (!record) return job;
    const state = inferState(record);
    return {
      ...job,
      state,
      verified: isVerified(record),
      ...(record.verifyReasons?.length ? { verifyReasons: record.verifyReasons } : {}),
      ...(record.program ? { program: record.program } : {}),
    };
  }));
  const merged = [...enriched, ...jobs.slice(20)];
  if (wantJson) {
    console.log(JSON.stringify({ ...listed, jobs: merged }, null, 2));
  } else {
    console.log(formatTaskListSummary({ jobs: merged }));
  }
}

async function runGet(): Promise<void> {
  if (!req.id) throw new Error("get 需要 id。");
  const [job, record] = await Promise.all([getTask(env, req.id), readTaskRecord(req.id)]);
  console.log(JSON.stringify({ job, record }, null, 2));
}

/**
 * 补核：对停在 verifying 的记录重新看结果与业务文件。
 * 用于核实规则变化或结果对象晚到的情况。
 */
async function runVerify(): Promise<void> {
  if (!req.id) throw new Error("verify 需要 id。");
  const record = await readTaskRecord(req.id);
  if (!record) throw new Error(`没有任务记录 ${req.id}`);
  const state = inferState(record);
  if (state === "succeeded" && isVerified(record)) {
    console.log(JSON.stringify({ id: req.id, state, verified: true, changed: false }, null, 2));
    return;
  }
  if (state !== "verifying" && state !== "running" && state !== "scheduled" && state !== "submitted") {
    throw new Error(`任务 ${req.id} 处于 ${state}，不再核实。`);
  }
  const detail = await getTask(env, req.id) as {
    job?: { status?: string; exitCode?: number | null };
  };
  // 从 submitted/scheduled 起步的记录要先走到 running 才能进 verifying。
  let current = record;
  if (state === "submitted" || state === "scheduled") {
    current = transitionTaskRecord(current, "running") ?? current;
  }
  const settled = await settleTask(current, {
    status: detail.job?.status,
    exitCode: detail.job?.exitCode ?? null,
  });
  await writeAudit({
    action: "task.verify",
    target: `task/${req.id}`,
    ok: settled.state === "succeeded",
    ...(settled.state === "succeeded"
      ? { detail: { resultBytes: settled.resultBytes } }
      : { error: (settled.verifyReasons ?? []).join("；") || "仍未核实通过" }),
  });
  console.log(JSON.stringify({
    id: req.id,
    state: settled.state,
    verified: settled.verified === true,
    verifyReasons: settled.verifyReasons ?? [],
    changed: settled.state !== state || settled.verified !== record.verified,
  }, null, 2));
}

async function runDelete(): Promise<void> {
  if (!req.id) throw new Error("delete 需要 id。");
  const result = await cancelTask(env, req.id);
  const record = await readTaskRecord(req.id);
  if (record) {
    await moveTask(record, "cancelled");
  }
  await writeAudit({ action: "task.cancel", target: `task/${req.id}`, ok: true });
  console.log(JSON.stringify(result, null, 2));
}

async function runSubmit(): Promise<void> {
  if (!req.program) throw new Error("submit 需要 program，指向一份程序清单。");
  const program = (await Bun.file(path.resolve(root, req.program)).json()) as Program;
  if (!program.command?.length) throw new Error("这份清单没有 command，当前入口只把命令交给分布式任务处理。");
  const nodes = knownNodes();
  const refused = explain(program, nodes);
  if (refused) {
    await writeAudit({
      action: "task.submit",
      target: `program/${program.name}`,
      ok: false,
      error: refused,
      detail: { program: program.name },
    });
    throw new Error(refused);
  }
  const chosen = select(program, nodes);
  const inputs = parseRefs(req.inputs, "inputs");
  const files = parseRefs(req.files, "files");
  // 只有真的要读写业务文件时才要求分布式FS 健康。
  // echo 这类不碰文件的程序不该被文件系统的健康状态拦住。
  if (inputs.length > 0 || files.length > 0) {
    await requireStorage();
  }
  const idempotencyKey = businessIdempotencyKey({
    program: program.name,
    explicit: req.idempotencyKey,
    inputs,
    files,
  });
  await publishLocalIdentity();

  if (chosen && chosen.id !== "local") {
    const placeholderId = `waiting-${program.name}`;
    await putRecord(env, namespace, `task/${placeholderId}`, JSON.stringify(buildTaskRecord({
      id: placeholderId,
      program: program.name,
      namespace,
      node: chosen.id,
      waiting: true,
      inputs,
      files,
      outputs: jobOutputKeys(namespace, placeholderId),
    })));
    await writeAudit({
      action: "task.submit",
      target: `task/${placeholderId}`,
      ok: true,
      detail: { program: program.name, node: chosen.id, delegated: true },
    });
    console.log(`${program.name} 交给 ${chosen.id}（${chosen.os}/${chosen.arch}）领取。本机不对齐，不会在这里跑。`);
    return;
  }

  if (wantGui(program)) {
    // GUI 不进 stardust seatbelt：在 Mos 本机起私有屏/本机会话。
    const result = await submitGuiLocal({
      root,
      env,
      namespace,
      program,
      programPath: req.program,
      inputs,
      files,
      idempotencyKey: req.idempotencyKey,
      ensurePortal: req.uiPortal === true,
      uiHoldSec: typeof req.uiHoldSec === "number" ? req.uiHoldSec : undefined,
      awaitUiHold: true,
    });
    await writeAudit({
      action: "task.submit",
      target: `task/${result.job.id}`,
      ok: true,
      detail: { program: program.name, ui: result.ui.kind },
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  // 任务可能被派到集群里任意一台，所以任务环境里的 S3 地址必须是
  // 各节点都能访问的集群地址，不能写 127.0.0.1。
  // 优先用 MOS_TASK_S3_BASE（在 system.local.env 里按集群配），
  // 没有时才退回本机地址（单机部署够用）。
  const taskS3Base = env.MOS_TASK_S3_BASE?.trim().replace(/\/$/, "");
  const s3Base = taskS3Base
    || env.S3DFS_API_URL?.replace(/\/$/, "")
    || `${env.S3DFS_API_SCHEME ?? "http"}://${env.S3DFS_API_HOST ?? "127.0.0.1"}:${env.S3DFS_API_PORT ?? "9000"}`;
  const jobEnv = (inputs.length || files.length)
    ? remoteFileEnv({
      apiBase: s3Base,
      namespace,
      inputs,
      files,
      credentials: s3Credentials(env),
      expiresSec: Number(env.MOS_FILE_URL_TTL_SEC ?? "21600") || 21600,
    })
    : {};
  const submitted = await submitTask(env, namespace, {
    idempotencyKey,
    command: program.command,
    env: jobEnv,
  });
  const jobId = submitted.job?.id ?? program.name;
  const outputs = {
    bucket: "stardust",
    log: submitted.job?.logKey ?? jobOutputKeys(namespace, jobId).log,
    result: submitted.job?.resultKey ?? jobOutputKeys(namespace, jobId).result,
  };
  // 幂等命中同一件工作时不回到 submitted，保住已有状态与核实结果。
  const existing = await readTaskRecord(jobId);
  const alreadySettled = Boolean(
    existing && (existing.state === "succeeded" || existing.state === "failed"
      || existing.state === "cancelled" || existing.state === "rejected"),
  );
  let record = existing ?? buildTaskRecord({
    id: jobId,
    program: program.name,
    namespace,
    node: "local",
    inputs,
    files,
    outputs,
  });
  if (!alreadySettled) {
    // stardust 已受理：记录从 submitted 推进到 scheduled。
    record = transitionTaskRecord(record, "scheduled") ?? record;
    await saveTaskRecord(record);
    await writeAudit({
      action: "task.submit",
      target: `task/${jobId}`,
      ok: true,
      detail: { program: program.name, idempotencyKey },
    });
  }

  const shouldWait = req.wait === true || files.length > 0;
  if (shouldWait && !alreadySettled) {
    const done = await waitTask(env, jobId);
    const detail = await getTask(env, jobId) as {
      job?: { status?: string; exitCode?: number | null };
    };
    const exitCode = detail.job?.exitCode ?? null;
    record = transitionTaskRecord(record, "running") ?? record;
    await saveTaskRecord(record);
    record = await settleTask(record, { status: done.status, exitCode });
    if (record.state === "failed" || record.state === "cancelled" || record.state === "rejected") {
      await writeAudit({
        action: "task.finish",
        target: `task/${jobId}`,
        ok: false,
        error: record.lastError ?? `任务没有成功：${done.status}`,
      });
      throw new Error(`任务没有成功：${jobId} ${done.status}`);
    }
    if (record.state !== "succeeded" || record.verified !== true) {
      const why = (record.verifyReasons ?? []).join("；") || "结果未核实";
      await writeAudit({
        action: "task.finish",
        target: `task/${jobId}`,
        ok: false,
        error: why,
      });
      throw new Error(`任务未核实通过：${jobId}。${why}`);
    }
    await writeAudit({
      action: "task.finish",
      target: `task/${jobId}`,
      ok: true,
      detail: { exitCode, durationMs: record.durationMs },
    });
  }

  console.log(JSON.stringify({ ...submitted, idempotencyKey, state: record.state }, null, 2));
}

async function runFile(): Promise<void> {
  await requireStorage();
  if (!req.path) throw new Error("file 需要 path，指向已经写完的整份文件。");
  const abs = path.resolve(root, req.path);
  const recordDir = path.resolve(root, env.RECORD_DIR || "var/record");
  if (abs === recordDir || abs.startsWith(recordDir + path.sep)) {
    throw new Error("记录库的日志留在本机目录，不进入文件交接。");
  }
  const body = await readFile(abs);
  const key = path.basename(abs);
  try {
    await putFile(env, namespace, "files", key, body);
  } catch (err) {
    await writeAudit({
      action: "file.handoff",
      target: `files/${key}`,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
  await writeAudit({
    action: "file.handoff",
    target: `files/${key}`,
    ok: true,
    detail: { bytes: body.byteLength },
  });
  console.log(`文件已交接。${key} 已进入分布式 S3DFS 的 ${namespace}。`);
}

try {
  if (op === "list") {
    await runList();
  } else if (op === "get") {
    await runGet();
  } else if (op === "verify") {
    await runVerify();
  } else if (op === "delete") {
    await runDelete();
  } else if (op === "submit") {
    await runSubmit();
  } else if (op === "file") {
    await runFile();
  } else {
    throw new Error("op 只能是 submit、get、verify、list、delete、file。");
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(2);
}
