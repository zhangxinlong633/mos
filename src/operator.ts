// 运营动作：提交、查看、列出、取消任务。命令行入口和网关共用一份，网关常驻时连接与工人快照跨请求复用。
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import os from "node:os";
import { readFile } from "node:fs/promises";
import {
  cancelTask,
  getFile,
  getFileBytes,
  getRecord,
  getTask,
  getTaskLog,
  getTaskResult,
  listWorkers,
  listTasks,
  putFile,
  putRecord,
  s3dfsHealth,
  scanRecordKeys,
  submitTask,
  waitTask,
  type JobProgress,
  type SystemEnv,
} from "./client.ts";
import { mosFetch } from "./tls-fetch.ts";
import { serviceOrigin } from "./client.ts";
import { buildAuditEntry, auditKey } from "./audit.ts";
import { detectGuiCapability } from "./gui/capability.ts";
import { submitGuiLocal } from "./gui/submit.ts";
import { businessIdempotencyKey } from "./idempotency.ts";
import { s3Credentials } from "./s3-sign.ts";
import { buildNodeIdentity, localNodeId, nodeIdentityKey } from "./node-identity.ts";
import {
  fits,
  hostArch,
  hostOs,
  wantGui,
  type Node,
  type Program,
} from "./place.ts";
import { acceptsCapacityLabel, averageDurationByNode, capToApproved, nodeFromWorker, planPlacement, taskLabel, type WorkerHeartbeat } from "./task-placement.ts";
import { newGangId, planGangPlacement, rollbackGangSubmissions } from "./gang.ts";
import { orderByFairShare } from "./fair-share.ts";
import { executePreemption, pickPreemptVictims } from "./preempt.ts";
import { validateAiContract } from "./ai-contract.ts";
import { recordAiDecision, resumeAiSession } from "./ai-session.ts";
import { memberStore } from "./member-store.ts";
import { authzEnabled, GrantDenied, requireAuthzStorage, requireGrant, roleForOp } from "./grant.ts";
import { quotaExceeded, readQuota } from "./quota.ts";
import { namespaceUsage } from "./usage.ts";
import { liveReservations, reservedNeed, writeReservation } from "./reserve.ts";
import { readSecret, redactSecrets } from "./secrets.ts";
import { resolveSecrets } from "./secrets.ts";
import { newTraceId } from "./trace.ts";
import { stageDurations } from "./trace-stages.ts";
import { locateFile } from "./client.ts";
import { auditDigest } from "./audit-chain.ts";
import { pullMemberTable, type MemberTable } from "./membership.ts";
import type { Capacity } from "./resources.ts";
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
import { foldStardustStatus, isTerminal, verifyCompletion, type MosTaskState } from "./task-state.ts";
import { formatTaskListSummary } from "./task-list-view.ts";
import { remoteFileEnv } from "./work-files.ts";
import { batchSnapshot, mapBatch, parseBatchJobs } from "./submit-batch.ts";

export type OperateRequest = {
  op?: string;
  program?: string;
  id?: string;
  path?: string;
  inputs?: FileRef[];
  files?: FileRef[];
  idempotencyKey?: string;
  wait?: boolean;
  waitSec?: number;
  /** result / log 最多返回多少字节，默认 32 KiB。 */
  maxBytes?: number;
  count?: number;
  jobs?: unknown;
  /** 驾驶台：无 url 也挂浏览器入口页。 */
  uiPortal?: boolean;
  /** 入口页挂住秒数。 */
  uiHoldSec?: number;
  format?: "json" | "summary";
  /** 要操作的命名空间。不写就用这台入口的命名空间。 */
  namespace?: string;
  rerunOf?: string;
  graceSec?: number;
  gang?: boolean;
  gangId?: string;
  gangIndex?: number;
  gangSize?: number;
  reserveSec?: number;
  intervalSec?: number;
  cronId?: string;
  key?: string;
  bucket?: string;
  sessionId?: string;
  summary?: string;
  decisionKind?: "submit" | "confirm" | "note";
};

export type AuditInput = {
  action: string;
  target: string;
  ok: boolean;
  detail?: Record<string, unknown>;
  error?: string;
};

export type Operator = {
  /** 返回要交给调用方的文本；失败时抛错。网关按请求传入 caller。 */
  run(req: OperateRequest, as?: { caller?: string }): Promise<string>;
  audit(input: AuditInput): Promise<void>;
};

const callers = new AsyncLocalStorage<string>();

type BatchContext = {
  workers: () => Promise<WorkerHeartbeat[]>;
  program: (file: string) => Promise<Program>;
  storage: () => Promise<void>;
  identity: () => Promise<void>;
};

class TaskRecordWriteError extends Error {
  constructor(readonly jobId: string, cause: unknown) {
    super(`任务 ${jobId} 已受理，但任务账未确认：${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

async function readProgram(file: string): Promise<Program> {
  return await Bun.file(file).json() as Program;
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

export function createOperator(opts: {
  root: string;
  env: SystemEnv;
  namespace: string;
  actor?: string;
  /** 授权主体。开了 MOS_AUTHZ 时按它查角色。 */
  caller?: string;
  /** 跨请求共用的工人清单快照有效期。 */
  workersTtlMs?: number;
}): Operator {
  const { root, env, namespace } = opts;
  const actor = opts.actor ?? (process.env.MOS_ACTOR || "neo");
  const defaultCaller = opts.caller ?? (env.MOS_CALLER?.trim() || actor);
  const who = () => callers.getStore() ?? defaultCaller;
  const nodeId = localNodeId(env);
  const sharedWorkers = batchSnapshot(
    () => listWorkers(env, AbortSignal.timeout(10_000)),
    opts.workersTtlMs ?? 2_000,
  );

  // 成员表按版本号增量拉取，版本没变只花一次请求；读不到时不按核定值压，凭证仍会拦。
  let members: MemberTable | null = null;
  const approvedCapacity = batchSnapshot(async (): Promise<Map<string, Capacity>> => {
    try {
      members = await pullMemberTable(memberStore(env), members);
    } catch {
      // 记录服务不在时沿用上一份。
    }
    return new Map((members?.members ?? []).flatMap((m) => (m.capacity ? [[m.id, m.capacity] as const] : [])));
  }, opts.workersTtlMs ?? 2_000);

  async function knownNodes(
    program: Program,
    liveOnly: boolean,
    readWorkers: () => Promise<WorkerHeartbeat[]> = sharedWorkers,
  ): Promise<Node[]> {
    try {
      const workers = await readWorkers();
      const approved = await approvedCapacity();
      if (liveOnly || workers.some((w) => Array.isArray(w.labels) && w.labels.some((label) => label.startsWith("mos.node.")))) {
        const nodes = new Map<string, Node>();
        for (const worker of workers) {
          const reported = nodeFromWorker(worker);
          if (!reported) continue;
          const node = capToApproved(reported, approved.get(reported.id));
          if (liveOnly && fits(program, node) && !worker.labels?.includes(taskLabel(program, node))) continue;
          nodes.set(node.id, node);
        }
        return [...nodes.values()];
      }
    } catch (err) {
      if (liveOnly) throw err;
      // 只有普通任务允许回退到旧部署配置。
    }
    const local: Node = {
      id: nodeId,
      os: hostOs(),
      arch: hostArch(),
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
    const nodes: Node[] = [];
    for (const node of [local, ...extra]) {
      if (!nodes.some((item) => item.id === node.id)) nodes.push(node);
    }
    return nodes;
  }

  async function requireStorage(): Promise<void> {
    const health = await s3dfsHealth(env);
    if (!health.ok) throw new Error(s3dfsReadyMessage(false));
  }

  /** 统一审计：管理动作留痕在命名空间里，失败也不吞。 */
  let auditSeq = 0;
  let auditPrev = "0".repeat(64);

  async function writeAudit(input: AuditInput): Promise<void> {
    const now = Date.now();
    auditSeq += 1;
    const entry = buildAuditEntry({
      actor: who(),
      node: nodeId,
      action: input.action,
      target: input.target,
      ok: input.ok,
      namespace,
      now,
      ...(input.detail ? { detail: input.detail } : {}),
      ...(input.error ? { error: input.error } : {}),
    });
    const digest = auditDigest(entry, auditPrev);
    const chained = { ...entry, prev: auditPrev, digest };
    auditPrev = digest;
    try {
      await putRecord(env, namespace, auditKey({ now, seq: auditSeq }), JSON.stringify(chained));
    } catch {
      // 审计写不进不该拦住业务，但也不假装写过。
    }
  }

  /** 本节点身份：系统、CPU、能力、心跳，写进 node/<id>。 */
  async function publishLocalIdentity(): Promise<void> {
    const gui = detectGuiCapability();
    const identity = buildNodeIdentity({
      nodeId,
      os: hostOs(),
      arch: hostArch(),
      hostname: os.hostname(),
      capabilities: { wasm: env.WASM === "1", gui },
    });
    await putRecord(env, namespace, nodeIdentityKey(nodeId), JSON.stringify(identity));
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
    moveOpts: { lastError?: string } = {},
  ): Promise<boolean> {
    const next = transitionTaskRecord(record, to, moveOpts);
    if (!next) return false;
    await saveTaskRecord(next);
    return true;
  }

  /**
   * 核实结果是否真的落地：退出码 0、结果对象非空、业务文件都在。
   * 不满足就留在 verifying，并写清缺什么。
   */
  async function settleTask(record: TaskRecord, job: JobProgress): Promise<TaskRecord> {
    const state = inferState(record);
    if (isTerminal(state)) return record;
    const target = foldStardustStatus(job.status);
    if (target === "unknown") throw new Error(`任务 ${record.id} 没有可识别的执行状态。`);
    if (state === "submitted") record = transitionTaskRecord(record, "scheduled") ?? record;
    // 等待结束不等于执行结束。只有 stardust 明确成功才读取并核实产物。
    if (target !== "verifying") {
      const next = transitionTaskRecord(record, target, {
        lastError: isTerminal(target) ? job.lastError || `任务状态：${job.status}` : undefined,
      });
      if (!next) return record;
      if (isTerminal(target)) {
        next.exitCode = job.exitCode ?? null;
        next.stages = stageDurations({
          submitMs: record.stages?.submitMs,
          createdAt: job.createdAt,
          claimedAt: job.claimedAt,
          executionStartedAt: job.executionStartedAt,
          executionFinishedAt: job.executionFinishedAt,
          finishedAt: job.finishedAt ?? job.updatedAt,
          verifiedAt: null,
        });
      }
      if (state !== next.state) await saveTaskRecord(next);
      return next;
    }
    if (inferState(record) === "scheduled") record = transitionTaskRecord(record, "running") ?? record;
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
    settled.stages = stageDurations({
      submitMs: record.stages?.submitMs,
      createdAt: job.createdAt,
      claimedAt: job.claimedAt,
      executionStartedAt: job.executionStartedAt,
      executionFinishedAt: job.executionFinishedAt,
      finishedAt: job.finishedAt ?? job.updatedAt,
      verifiedAt: Date.now(),
    });
    await saveTaskRecord(settled);
    return settled;
  }

  async function runList(req: OperateRequest): Promise<string> {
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
        ...(record.stages ? { stages: record.stages } : {}),
        ...(record.traceId ? { traceId: record.traceId } : {}),
      };
    }));
    const merged = [...enriched, ...jobs.slice(20)];
    return wantJson
      ? JSON.stringify({ ...listed, jobs: merged }, null, 2)
      : formatTaskListSummary({ jobs: merged });
  }

  async function runGet(req: OperateRequest): Promise<string> {
    if (!req.id) throw new Error("get 需要 id。");
    const [job, loaded] = await Promise.all([getTask(env, req.id), readTaskRecord(req.id)]);
    let record = loaded;
    const jobNs = (job as { job?: { namespace?: string | null } }).job?.namespace;
    if (jobNs && jobNs !== namespace) throw new GrantDenied(`任务 ${req.id} 不在命名空间 ${namespace}。`);
    if (record?.waiting && record.waitUntil && Date.now() > record.waitUntil && !isTerminal(inferState(record))) {
      const status = (job as { job?: { status?: string } }).job?.status;
      if (status === "queued") {
        await cancelTask(env, req.id).catch(() => undefined);
        if (await moveTask(record, "failed", { lastError: "等待对得上的机器超时" })) {
          record = { ...record, state: "failed", lastError: "等待对得上的机器超时" };
        }
      }
    }
    const secrets = record?.secrets?.length
      ? await Promise.all(record.secrets.map((name) => readSecret(env, name).catch(() => null)))
      : [];
    const text = JSON.stringify({ job, record }, null, 2);
    return redactSecrets(text, secrets.filter((item): item is string => Boolean(item)));
  }

  function checkTaskNamespace(job: unknown): void {
    const jobNs = (job as { job?: { namespace?: string | null } })?.job?.namespace;
    if (jobNs && jobNs !== namespace) throw new GrantDenied(`任务不在命名空间 ${namespace}。`);
  }

  /** 等已有任务进入终态；成功时顺手核实，结果和阶段都回给调用方。 */
  async function runWait(req: OperateRequest): Promise<string> {
    if (!req.id) throw new Error("wait 需要 id。");
    const record = await readTaskRecord(req.id);
    if (!record) throw new Error(`没有任务记录 ${req.id}`);
    const waitSec = req.waitSec ?? 10;
    if (!Number.isInteger(waitSec) || waitSec < 1 || waitSec > 3600) {
      throw new Error("waitSec 必须是 1 到 3600 之间的整数。");
    }
    checkTaskNamespace(await getTask(env, req.id));
    const job = await waitTask(env, req.id, waitSec * 4);
    // 即使等待超时，也把已看到的 queued/running 写回，避免返回过时的 scheduled。
    const settled = await settleTask(record, job);
    return JSON.stringify({
      id: req.id,
      state: inferState(settled),
      verified: isVerified(settled),
      ...(job.waitTimedOut ? { waitTimedOut: true } : {}),
      ...(settled.verifyReasons?.length ? { verifyReasons: settled.verifyReasons } : {}),
      ...(settled.stages ? { stages: settled.stages } : {}),
    }, null, 2);
  }

  /** 读回任务结果或日志正文，给工具调用限一个稳定的小窗口。 */
  async function runJobText(req: OperateRequest, kind: "log" | "result"): Promise<string> {
    if (!req.id) throw new Error(`${kind} 需要 id。`);
    const record = await readTaskRecord(req.id);
    if (!record) throw new Error(`没有任务记录 ${req.id}`);
    checkTaskNamespace(await getTask(env, req.id));
    const text = kind === "log" ? await getTaskLog(env, req.id) : await getTaskResult(env, req.id);
    const requested = req.maxBytes ?? 32 * 1024;
    if (!Number.isFinite(requested)) throw new Error("maxBytes 要是数字。");
    const limit = Math.max(1024, Math.min(256 * 1024, Math.trunc(requested)));
    const bytes = Buffer.from(text, "utf8");
    let end = limit;
    while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1;
    const clipped = bytes.length > limit ? bytes.subarray(0, end).toString("utf8") : text;
    return JSON.stringify({
      id: req.id,
      kind,
      state: inferState(record),
      verified: isVerified(record),
      bytes: bytes.length,
      text: clipped,
      truncated: bytes.length > limit,
    }, null, 2);
  }

  /**
   * 补核：对停在 verifying 的记录重新看结果与业务文件。
   * 用于核实规则变化或结果对象晚到的情况。
   */
  async function runVerify(req: OperateRequest): Promise<string> {
    if (!req.id) throw new Error("verify 需要 id。");
    const record = await readTaskRecord(req.id);
    if (!record) throw new Error(`没有任务记录 ${req.id}`);
    const state = inferState(record);
    if (state === "succeeded" && isVerified(record)) {
      return JSON.stringify({ id: req.id, state, verified: true, changed: false }, null, 2);
    }
    if (state !== "verifying" && state !== "running" && state !== "scheduled" && state !== "submitted") {
      throw new Error(`任务 ${req.id} 处于 ${state}，不再核实。`);
    }
    const detail = await getTask(env, req.id) as { job?: JobProgress };
    const settled = await settleTask(record, detail.job ?? {});
    await writeAudit({
      action: "task.verify",
      target: `task/${req.id}`,
      ok: settled.state === "succeeded",
      ...(settled.state === "succeeded"
        ? { detail: { resultBytes: settled.resultBytes } }
        : { error: settled.lastError || (settled.verifyReasons ?? []).join("；") || `当前状态：${settled.state}` }),
    });
    return JSON.stringify({
      id: req.id,
      state: settled.state,
      verified: settled.verified === true,
      verifyReasons: settled.verifyReasons ?? [],
      changed: settled.state !== state || settled.verified !== record.verified,
    }, null, 2);
  }

  async function runDelete(req: OperateRequest): Promise<string> {
    if (!req.id) throw new Error("delete 需要 id。");
    if (authzEnabled(env)) {
      const record = await readTaskRecord(req.id);
      const role = await requireGrant(env, { subject: who(), namespace, need: "submit" });
      if (role === "submit" && record?.caller !== who()) {
        throw new GrantDenied(`${who()} 只能取消自己提交的任务。`);
      }
    }
    const graceSec = req.graceSec ?? 0;
    if (graceSec > 0) {
      await putRecord(env, namespace, `cancel/${req.id}`, JSON.stringify({ graceSec, at: Date.now() }));
      await Bun.sleep(Math.min(graceSec, 60) * 1000);
    }
    const result = await cancelTask(env, req.id);
    const record = await readTaskRecord(req.id);
    if (record) {
      await moveTask(record, "cancelled");
    }
    await writeAudit({ action: "task.cancel", target: `task/${req.id}`, ok: true, detail: { graceSec } });
    return JSON.stringify(result, null, 2);
  }

  async function runSubmit(req: OperateRequest, preview = false, batch?: BatchContext) {
    const submitStartedAt = Date.now();
    if (!req.program) throw new Error("需要 program，指向一份程序清单。");
    const program = await (batch?.program ?? readProgram)(path.resolve(root, req.program));
    if (!program.command?.length) throw new Error("这份清单没有 command，当前入口只把命令交给分布式任务处理。");
    validateAiContract(program, namespace);
    const inputs = parseRefs(req.inputs, "inputs");
    const files = parseRefs(req.files, "files");
    requireAuthzStorage(env, files);
    const quota = await readQuota(env, namespace).catch(() => null);
    if (quota) {
      const usage = await namespaceUsage(env, namespace);
      const why = quotaExceeded(quota, usage, program.resources);
      if (why) throw new Error(why);
    }
    const held = reservedNeed(await liveReservations(env, namespace));
    if (held.cpu || held.gpu) {
      const needCpu = program.resources?.cpu ?? 0;
      const needGpu = program.resources?.gpu ?? 0;
      if ((held.cpu && needCpu && needCpu < held.cpu) || (held.gpu && needGpu && needGpu < held.gpu)) {
        throw new Error("有更大的任务正在预留机器，小任务先排队。");
      }
    }
    if (req.reserveSec && program.resources) {
      await writeReservation(env, namespace, {
        id: `${Date.now().toString(36)}`,
        namespace,
        cpu: program.resources.cpu,
        gpu: program.resources.gpu,
        until: Date.now() + Math.min(3600, req.reserveSec) * 1000,
      });
    }
    const idempotencyKey = businessIdempotencyKey({
      program: program.name,
      resources: program.resources,
      timeoutSec: program.timeoutSec,
      explicit: req.idempotencyKey,
      inputs,
      files,
    });
    let label: string;
    try {
      if (wantGui(program) && (batch || preview || program.resources !== undefined || program.timeoutSec !== undefined)) {
        throw new Error("本机 GUI 不支持批量提交、分布式预检、resources 或 timeoutSec。");
      }
      const timeout = program.timeoutSec;
      if (timeout !== undefined && (!Number.isInteger(timeout) || timeout < 1 || timeout > 3600)) {
        throw new Error("timeoutSec 必须是 1 到 3600 之间的整数。");
      }
      if (req.waitSec !== undefined && (!Number.isInteger(req.waitSec) || req.waitSec < 1 || req.waitSec > 3600)) {
        throw new Error("waitSec 必须是 1 到 3600 之间的整数。");
      }
      const nodes = await knownNodes(program, !!batch || preview || program.resources !== undefined, batch?.workers);
      const nearBlocks: string[] = [];
      for (const ref of inputs) {
        const replicas = await locateFile(env, ref.bucket, ref.key, namespace).catch(() => []);
        for (const row of replicas) {
          if (row.nodeId && !nearBlocks.includes(row.nodeId)) nearBlocks.push(row.nodeId);
        }
      }
      let durationByNode: Record<string, number> = {};
      if (!batch && nodes.length > 1) {
        const recentKeys = await scanRecordKeys(env, namespace, "task/", 200).catch(() => [] as string[]);
        const recentRows: TaskRecord[] = [];
        for (const key of recentKeys.slice(-40)) {
          const raw = await getRecord(env, namespace, key).catch(() => null);
          if (!raw) continue;
          try { recentRows.push(JSON.parse(raw) as TaskRecord); } catch {}
        }
        durationByNode = averageDurationByNode(recentRows, program.name);
      }
      const plan = planPlacement(program, nodes, idempotencyKey, durationByNode, nearBlocks);
      if (preview) {
        const count = req.count ?? 1;
        if (!Number.isSafeInteger(count) || count < 1) throw new Error("count 必须是正整数。");
        const keys = await scanRecordKeys(env, namespace, "task/", 200).catch(() => [] as string[]);
        const samples: number[] = [];
        for (const key of keys.slice(-40)) {
          const raw = await getRecord(env, namespace, key).catch(() => null);
          if (!raw) continue;
          const row = JSON.parse(raw) as { program?: string; durationMs?: number };
          if (row.program === program.name && row.durationMs) samples.push(row.durationMs);
        }
        const estimateMs = samples.length ? Math.round(samples.reduce((a, b) => a + b, 0) / samples.length) : null;
        return {
          program: program.name, count, shortfall: Math.max(0, count - plan.matched), ...plan, estimateMs,
        };
      }
      if (!plan.label) {
        if ((program.waitPolicy ?? "fail") === "wait") label = "";
        else throw new Error(plan.reason ?? "没有能领取任务的工人。");
      } else {
        label = plan.label;
      }
    } catch (err) {
      if (preview) throw err;
      await writeAudit({
        action: "task.submit",
        target: `program/${program.name}`,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        detail: { program: program.name },
      });
      throw err;
    }
    // 只有真的要读写业务文件时才要求分布式FS 健康。
    // echo 这类不碰文件的程序不该被文件系统的健康状态拦住。
    if (inputs.length > 0 || files.length > 0) {
      await (batch?.storage ?? requireStorage)();
    }
    await (batch?.identity ?? publishLocalIdentity)();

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
      return result;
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
    const secrets = program.secrets?.length ? await resolveSecrets(env, program.secrets) : {};
    const traceId = newTraceId();
    const submitted = await submitTask(env, namespace, {
      idempotencyKey,
      command: program.command,
      env: {
        ...jobEnv,
        ...secrets,
        MOS_TRACE_ID: traceId,
        ...(program.resources?.cpu ? { MOS_CPU: String(program.resources.cpu) } : {}),
        ...(program.resources?.gpu ? { MOS_GPU: String(program.resources.gpu) } : {}),
        ...(req.graceSec ? { MOS_GRACE_SEC: String(req.graceSec) } : {}),
        ...(req.gangId ? { MOS_GANG_ID: req.gangId, MOS_GANG_INDEX: String(req.gangIndex ?? 0), MOS_GANG_SIZE: String(req.gangSize ?? 1) } : {}),
      },
      ...(label ? { label } : {}),
      timeoutSec: program.timeoutSec,
      priority: program.priority,
      delaySec: program.delaySec,
      caller: who(),
      dependsOn: program.dependsOn,
    });
    const submitMs = Math.max(0, Date.now() - submitStartedAt);
    const jobId = submitted.job?.id;
    if (!jobId) throw new Error("任务服务没有返回任务编号。");
    if (submitted.created === false && (
      (program.resources && !acceptsCapacityLabel(program, submitted.job?.label)) ||
      (program.timeoutSec !== undefined && submitted.job?.timeoutSec !== program.timeoutSec)
    )) {
      throw new Error(`幂等键已关联到不同规格或时限的任务 ${jobId}。`);
    }
    const outputs = {
      bucket: "stardust",
      log: submitted.job?.logKey ?? jobOutputKeys(namespace, jobId).log,
      result: submitted.job?.resultKey ?? jobOutputKeys(namespace, jobId).result,
    };
    // 幂等命中同一件工作时不回到 submitted，保住已有状态与核实结果。
    const existing = await readTaskRecord(jobId).catch((err) => { throw new TaskRecordWriteError(jobId, err); });
    const alreadySettled = existing && isTerminal(inferState(existing));
    let record = existing ?? buildTaskRecord({
      id: jobId,
      program: program.name,
      namespace,
      caller: who(),
      traceId,
      rerunOf: req.rerunOf,
      programPath: req.program,
      label: submitted.job?.label ?? (label || undefined),
      priority: program.priority,
      gangId: req.gangId,
      gangIndex: req.gangIndex,
      gangSize: req.gangSize,
      secrets: program.secrets,
      resources: program.resources,
      waiting: (program.waitPolicy ?? "fail") === "wait",
      waitUntil: program.waitSec ? Date.now() + program.waitSec * 1000 : undefined,
      ai: (program.model || program.tools?.length || program.allowNamespace)
        ? { model: program.model, tools: program.tools, allowNamespace: program.allowNamespace }
        : undefined,
      inputs,
      files,
      outputs,
      ...(submitted.created !== false ? { stages: { submitMs } } : {}),
    });
    if (!alreadySettled) {
      // stardust 已受理：记录从 submitted 推进到 scheduled。
      record = transitionTaskRecord(record, "scheduled") ?? record;
      await saveTaskRecord(record).catch((err) => { throw new TaskRecordWriteError(jobId, err); });
      await writeAudit({
        action: "task.submit",
        target: `task/${jobId}`,
        ok: true,
        detail: {
          program: program.name,
          idempotencyKey,
          label: submitted.job?.label ?? label,
          resources: program.resources,
          timeoutSec: program.timeoutSec,
        },
      });
    }

    const shouldWait = !batch && (req.wait === true || files.length > 0);
    if (shouldWait && !alreadySettled) {
      let done: JobProgress;
      const totalWaitSec = req.waitSec ?? 10;
      const preemptAfterSec = program.preemptAfterSec;
      if (preemptAfterSec && preemptAfterSec > 0 && preemptAfterSec < totalWaitSec) {
        done = await waitTask(env, jobId, preemptAfterSec * 4);
        if (done.waitTimedOut && done.status === "queued") {
          const allKeys = await scanRecordKeys(env, namespace, "task/", 200).catch(() => [] as string[]);
          const runningRecords: TaskRecord[] = [];
          for (const key of allKeys) {
            const raw = await getRecord(env, namespace, key).catch(() => null);
            if (!raw) continue;
            try { runningRecords.push(JSON.parse(raw) as TaskRecord); } catch {}
          }
          const victims = pickPreemptVictims(
            { jobId, namespace, priority: program.priority, label: submitted.job?.label ?? (label || undefined) },
            runningRecords,
            1,
          );
          if (victims.length > 0) {
            await executePreemption(
              {
                cancel: async (id) => { await cancelTask(env, id); },
                saveRecord: async (rec) => { await saveTaskRecord(rec); },
                requeue: async (victim) => {
                  if (!victim.programPath) return null;
                  const res = await runSubmit({
                    op: "submit",
                    program: victim.programPath,
                    inputs: victim.inputs,
                    files: victim.files,
                    rerunOf: victim.id,
                    idempotencyKey: `preempt-${victim.id}-${(victim.preemptedCount ?? 0) + 1}`,
                  });
                  return "job" in res ? (res.job?.id ?? null) : null;
                },
                audit: writeAudit,
              },
              {
                incoming: { jobId, namespace, priority: program.priority, label: submitted.job?.label ?? (label || undefined) },
                victims,
                graceSec: req.graceSec,
              },
            );
          }
          const remainSec = Math.max(1, totalWaitSec - preemptAfterSec);
          done = await waitTask(env, jobId, remainSec * 4);
        }
      } else {
        done = await waitTask(env, jobId, totalWaitSec * 4);
      }
      record = await settleTask(await readTaskRecord(jobId) ?? record, done);
      if (submitted.job) submitted.job.status = done.status;
      if (done.waitTimedOut && !isTerminal(inferState(record))) {
        return { ...submitted, idempotencyKey, state: record.state, waitTimedOut: true };
      }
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
        detail: { exitCode: record.exitCode, durationMs: record.durationMs },
      });
    }

    return { ...submitted, idempotencyKey, state: record.state };
  }

  async function runSubmitBatch(req: OperateRequest) {
    const jobs = parseBatchJobs(req.jobs);
    let gangId: string | undefined;
    if (req.gang) {
      const workers = await sharedWorkers();
      const approved = await approvedCapacity();
      const nodes = workers
        .map((worker) => nodeFromWorker(worker))
        .filter((node): node is Node => Boolean(node))
        .map((node) => capToApproved(node, approved.get(node.id)));
      const gangPrograms: Program[] = [];
      for (const job of jobs) {
        gangPrograms.push(await readProgram(path.resolve(root, job.program ?? "")));
      }
      const gangPlan = planGangPlacement(gangPrograms, nodes);
      if (!gangPlan.ok) {
        throw new Error(gangPlan.reason);
      }
      gangId = newGangId();
    }
    const programs = new Map<string, Promise<Program>>();
    let storage: Promise<void> | undefined;
    let identity: Promise<void> | undefined;
    const batch: BatchContext = {
      workers: sharedWorkers,
      program(file) {
        const cached = programs.get(file);
        if (cached) return cached;
        const loading = readProgram(file);
        programs.set(file, loading);
        return loading;
      },
      storage: () => storage ??= requireStorage(),
      identity: () => identity ??= publishLocalIdentity(),
    };
    let orderedJobs = jobs.map((job, index) => ({ job, index }));
    if (!gangId && jobs.some((j) => j.namespace && j.namespace !== namespace)) {
      const fairInputs = await Promise.all(orderedJobs.map(async ({ job, index }) => {
        const prog = job.program ? await batch.program(path.resolve(root, job.program)).catch(() => null) : null;
        return {
          namespace: job.namespace ?? namespace,
          resources: prog?.resources,
          payload: { job, index },
        };
      }));
      const usageByNs: Record<string, number> = {};
      for (const ns of new Set(fairInputs.map((i) => i.namespace))) {
        const u = await namespaceUsage(env, ns).catch(() => null);
        if (u) usageByNs[ns] = u.cpuHours + u.gpuHours * 4;
      }
      orderedJobs = orderByFairShare(fairInputs, usageByNs).map((item) => item.payload);
    }
    const results = await mapBatch(orderedJobs, async ({ job, index }) => {
      try {
        const reqWithGang: OperateRequest = gangId
          ? { ...job, gangId, gangIndex: index, gangSize: jobs.length }
          : job;
        const result = await runSubmit(reqWithGang, false, batch);
        if (!("job" in result) || !result.job?.id) throw new Error("任务服务没有返回任务编号。");
        return { ok: true, idempotencyKey: job.idempotencyKey, jobId: result.job.id, created: result.created };
      } catch (err) {
        return {
          ok: false,
          idempotencyKey: job.idempotencyKey,
          ...(err instanceof TaskRecordWriteError ? { jobId: err.jobId } : {}),
          error: err instanceof Error ? err.message : String(err),
        };
      }
    });
    const accepted = results.filter((item) => item.ok).length;
    if (gangId && accepted < results.length) {
      const submittedIds = results.map((item) => item.jobId).filter((id): id is string => Boolean(id));
      const rolled = await rollbackGangSubmissions(submittedIds, async (id) => {
        await cancelTask(env, id);
      });
      await writeAudit({
        action: "task.gang.rollback",
        target: `gang/${gangId}`,
        ok: rolled.failed.length === 0,
        detail: { gangId, total: results.length, accepted, cancelled: rolled.cancelled, rollbackFailed: rolled.failed },
      });
      return { gangId, accepted: 0, failed: results.length, rolledBack: rolled.cancelled, results };
    }
    return { ...(gangId ? { gangId } : {}), accepted, failed: results.length - accepted, results };
  }

  async function runFile(req: OperateRequest): Promise<string> {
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
    return `文件已交接。${key} 已进入分布式 S3DFS 的 ${namespace}。`;
  }

  async function runReadFile(req: OperateRequest): Promise<string> {
    const key = req.key?.trim() || (req.path ? path.basename(req.path) : "");
    if (!key) throw new Error("read-file 需要 key。");
    const bucket = req.bucket?.trim() || "files";
    if (bucket !== "files") throw new Error("受约束读回只允许读取 files 桶里的业务文件。");
    const maxBytes = Math.min(128 * 1024, Math.max(256, req.maxBytes ?? 32 * 1024));
    const got = await getFileBytes(env, namespace, bucket, key);
    if (!got) throw new Error(`命名空间 ${namespace} 里没有业务文件 ${bucket}/${key}。`);
    const totalBytes = got.bytes.byteLength;
    const truncated = totalBytes > maxBytes;
    const slice = truncated ? got.bytes.subarray(0, maxBytes) : got.bytes;
    const text = new TextDecoder().decode(slice);
    await writeAudit({
      action: "file.read",
      target: `${bucket}/${key}`,
      ok: true,
      detail: { totalBytes, returnedBytes: slice.byteLength, truncated },
    });
    return JSON.stringify({ bucket, key, namespace, bytes: totalBytes, truncated, text }, null, 2);
  }

  async function runAiDecision(req: OperateRequest): Promise<string> {
    const sessionId = req.sessionId?.trim() || "default";
    const summary = req.summary?.trim();
    if (!summary) throw new Error("ai-decision 需要 summary。");
    const saved = await recordAiDecision(env, namespace, sessionId, {
      at: Date.now(),
      node: nodeId,
      actor: who(),
      kind: req.decisionKind ?? "confirm",
      summary,
      ...(req.id ? { jobId: req.id } : {}),
      ...(req.files?.length ? { files: req.files.map((f) => `${f.bucket}/${f.key}`) } : {}),
    });
    await writeAudit({
      action: "ai.decision",
      target: `ai/session/${sessionId}`,
      ok: true,
      detail: { kind: req.decisionKind ?? "confirm", jobId: req.id },
    });
    return JSON.stringify(saved, null, 2);
  }

  async function runAiResume(req: OperateRequest): Promise<string> {
    const session = await resumeAiSession(env, namespace, req.sessionId?.trim());
    if (!session) return JSON.stringify({ found: false, namespace }, null, 2);
    return JSON.stringify({ found: true, ...session }, null, 2);
  }

  async function runCron(req: OperateRequest, listOnly: boolean): Promise<string> {
    if (listOnly) {
      const res = await mosFetch(env, `${serviceOrigin(env, "stardust")}/v1/cron`, {
        headers: { authorization: `Bearer ${env.STARDUST_TOKEN ?? ""}` },
      });
      return await res.text();
    }
    if (!req.program) throw new Error("cron 需要 program。");
    const program = await readProgram(path.resolve(root, req.program));
    const intervalSec = req.intervalSec ?? program.intervalSec ?? 60;
    const res = await mosFetch(env, `${serviceOrigin(env, "stardust")}/v1/cron`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${env.STARDUST_TOKEN ?? ""}` },
      body: JSON.stringify({ id: req.cronId, intervalSec, command: program.command }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(text || "周期任务没有写进去");
    await writeAudit({ action: "task.cron", target: req.program, ok: true, detail: { intervalSec } });
    return text;
  }

  async function run(req: OperateRequest, as?: { caller?: string }): Promise<string> {
    const caller = as?.caller?.trim() || defaultCaller;
    return await callers.run(caller, async () => {
      const op = req.op ?? "list";
      const asked = req.namespace?.trim();
      if (authzEnabled(env) && asked && asked !== namespace) {
        const message = `${who()} 不能查看命名空间 ${asked}，这台入口只服务 ${namespace}。`;
        await writeAudit({ action: `authz.${op}`, target: asked, ok: false, error: message, detail: { caller: who() } });
        throw new GrantDenied(message);
      }
      try {
        await requireGrant(env, { subject: who(), namespace, need: roleForOp(op) });
      } catch (err) {
        if (err instanceof GrantDenied) {
          await writeAudit({ action: `authz.${op}`, target: namespace, ok: false, error: err.message, detail: { caller: who() } });
        }
        throw err;
      }
      if (op === "list") return await runList(req);
      if (op === "get") return await runGet(req);
      if (op === "wait") return await runWait(req);
      if (op === "log" || op === "result") return await runJobText(req, op);
      if (op === "verify") return await runVerify(req);
      if (op === "delete") return await runDelete(req);
      if (op === "submit" || op === "plan") return JSON.stringify(await runSubmit(req, op === "plan"), null, 2);
      if (op === "submit-batch") return JSON.stringify(await runSubmitBatch(req), null, 2);
      if (op === "file") return await runFile(req);
      if (op === "read-file") return await runReadFile(req);
      if (op === "ai-decision") return await runAiDecision(req);
      if (op === "ai-resume") return await runAiResume(req);
      if (op === "cron" || op === "cron-list") return await runCron(req, op === "cron-list");
      throw new Error("op 只能是 plan、submit、submit-batch、get、wait、result、log、verify、list、delete、file、read-file、ai-decision、ai-resume、cron、cron-list。");
    });
  }

  return { run, audit: writeAudit };
}
