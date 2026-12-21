/** 任务在分布式 KVDB 里留下的账：状态、程序名、输入/输出对象键与核实结果。 */
import { canTransition, type CompletionVerdict, type MosTaskState } from "./task-state.ts";
import type { StageDurations } from "./trace-stages.ts";

export type FileRef = { bucket: string; key: string };

export type TaskOutputs = {
  bucket: string;
  log: string;
  result: string;
};

export type TaskUi = {
  kind: string;
  url?: string;
  note: string;
  display?: string;
  rfbPort?: number;
};

export type TaskRecord = {
  id: string;
  program: string;
  namespace: string;
  /** MOS 统一状态。不写时按旧记录推断。 */
  state?: MosTaskState;
  /** 结果与业务文件都已核实。只有 true 才代表真的做完。 */
  verified?: boolean;
  /** 核实没过的原因，供值班与驾驶台直接展示。 */
  verifyReasons?: string[];
  exitCode?: number | null;
  resultBytes?: number;
  resultChecksum?: string;
  submittedAt?: number;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  stages?: StageDurations;
  lastError?: string;
  node?: string;
  /** 提交者。开了授权以后，提交者只能取消自己的任务。 */
  caller?: string;
  traceId?: string;
  rerunOf?: string;
  programPath?: string;
  label?: string;
  priority?: number;
  gangId?: string;
  gangIndex?: number;
  gangSize?: number;
  preemptedCount?: number;
  preemptedBy?: string;
  preemptedReason?: string;
  requeuedAs?: string;
  secrets?: string[];
  resources?: { cpu?: number; memoryMiB?: number; gpu?: number };
  waiting?: boolean;
  waitUntil?: number;
  ai?: { model?: string; tools?: string[]; allowNamespace?: string };
  inputs: FileRef[];
  /** 任务处理留下的日志与结果对象。 */
  outputs: TaskOutputs;
  /** 业务上交进分布式 S3DFS 的输出文件（已关闭的整份）。 */
  files: FileRef[];
  /** 桌面 GUI 入口（私有屏 / 本机会话）。 */
  ui?: TaskUi;
};

/** stardust 把日志和结果放在桶 stardust、键 ns/<namespace>/jobs/<id>/… */
export function jobOutputKeys(namespace: string, jobId: string): TaskOutputs {
  return {
    bucket: "stardust",
    log: `ns/${namespace}/jobs/${jobId}/log`,
    result: `ns/${namespace}/jobs/${jobId}/result`,
  };
}

export function buildTaskRecord(input: {
  id: string;
  program: string;
  namespace: string;
  node?: string;
  caller?: string;
  traceId?: string;
  rerunOf?: string;
  programPath?: string;
  label?: string;
  priority?: number;
  gangId?: string;
  gangIndex?: number;
  gangSize?: number;
  preemptedCount?: number;
  secrets?: string[];
  resources?: { cpu?: number; memoryMiB?: number; gpu?: number };
  waiting?: boolean;
  waitUntil?: number;
  ai?: { model?: string; tools?: string[]; allowNamespace?: string };
  inputs?: FileRef[];
  files?: FileRef[];
  outputs: TaskOutputs;
  ui?: TaskUi;
  stages?: StageDurations;
  now?: number;
}): TaskRecord {
  const now = input.now ?? Date.now();
  return {
    id: input.id,
    program: input.program,
    namespace: input.namespace,
    state: input.waiting ? "scheduled" : "submitted",
    verified: false,
    exitCode: null,
    submittedAt: now,
    ...(input.node ? { node: input.node } : {}),
    ...(input.caller ? { caller: input.caller } : {}),
    ...(input.traceId ? { traceId: input.traceId } : {}),
    ...(input.rerunOf ? { rerunOf: input.rerunOf } : {}),
    ...(input.programPath ? { programPath: input.programPath } : {}),
    ...(input.label ? { label: input.label } : {}),
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    ...(input.gangId ? { gangId: input.gangId } : {}),
    ...(input.gangIndex !== undefined ? { gangIndex: input.gangIndex } : {}),
    ...(input.gangSize !== undefined ? { gangSize: input.gangSize } : {}),
    ...(input.preemptedCount ? { preemptedCount: input.preemptedCount } : {}),
    ...(input.secrets?.length ? { secrets: input.secrets } : {}),
    ...(input.resources ? { resources: input.resources } : {}),
    ...(input.waiting ? { waiting: true } : {}),
    ...(input.waitUntil ? { waitUntil: input.waitUntil } : {}),
    ...(input.ai ? { ai: input.ai } : {}),
    inputs: input.inputs ?? [],
    files: input.files ?? [],
    outputs: input.outputs,
    ...(input.ui ? { ui: input.ui } : {}),
    ...(input.stages ? { stages: input.stages } : {}),
  };
}

/** 旧记录没有 state 时按现有字段推断，不把它当成已完成。 */
export function inferState(record: TaskRecord): MosTaskState {
  if (record.state) return record.state;
  if (record.verified === true) return "succeeded";
  if (record.waiting) return "scheduled";
  if (record.ui) return "succeeded";
  return "unknown";
}

/**
 * 是否已核实。
 * 旧记录没有 `verified` 字段：GUI 任务是同步跑的，退出码非 0 会直接抛错，
 * 能留下记录就说明退出码为 0，按已核实处理；其余旧记录不推定。
 */
export function isVerified(record: { verified?: boolean; ui?: unknown }): boolean {
  if (typeof record.verified === "boolean") return record.verified;
  return record.ui != null;
}

/**
 * 推进状态。非法流转返回 null，由调用方保持原记录，
 * 避免竞态下旧写把已完成的任务改回进行中。
 */
export function transitionTaskRecord(
  record: TaskRecord,
  to: MosTaskState,
  opts: { now?: number; lastError?: string } = {},
): TaskRecord | null {
  const from = inferState(record);
  if (!canTransition(from, to)) return null;
  const now = opts.now ?? Date.now();
  const next: TaskRecord = { ...record, state: to };
  if (to === "running" && !record.startedAt) {
    next.startedAt = now;
  }
  if (to === "succeeded" || to === "failed" || to === "cancelled" || to === "rejected") {
    next.finishedAt = now;
    const base = record.startedAt ?? record.submittedAt;
    if (base) next.durationMs = Math.max(0, now - base);
  }
  if (opts.lastError) next.lastError = opts.lastError;
  if (to === "failed" || to === "cancelled" || to === "rejected") {
    next.verified = false;
  }
  return next;
}

/** 写入核实结果。未通过时留在 verifying，不写 finishedAt。 */
export function withCompletion(
  record: TaskRecord,
  input: {
    exitCode: number | null;
    verdict: CompletionVerdict;
    resultBytes: number;
    resultChecksum?: string;
    now?: number;
  },
): TaskRecord {
  const now = input.now ?? Date.now();
  const next: TaskRecord = {
    ...record,
    state: input.verdict.state,
    verified: input.verdict.verified,
    exitCode: input.exitCode,
    resultBytes: input.resultBytes,
    ...(input.resultChecksum ? { resultChecksum: input.resultChecksum } : {}),
    ...(input.verdict.reasons.length > 0 ? { verifyReasons: input.verdict.reasons } : { verifyReasons: [] }),
  };
  delete next.lastError;
  if (input.verdict.verified) {
    next.finishedAt = now;
    const base = record.startedAt ?? record.submittedAt;
    if (base) next.durationMs = Math.max(0, now - base);
  }
  return next;
}
