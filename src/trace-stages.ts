export type StageDurations = {
  submitMs?: number;
  queueMs?: number;
  claimMs?: number;
  runMs?: number;
  uploadMs?: number;
  verifyMs?: number;
};

/**
 * 把入口和 stardust 留下的时间拆成六段。
 * 旧任务没有 executionStartedAt / executionFinishedAt，仍退回 claimedAt → finishedAt 的 runMs。
 */
export function stageDurations(input: {
  submitMs?: number;
  createdAt?: string | null;
  claimedAt?: string | null;
  executionStartedAt?: string | null;
  executionFinishedAt?: string | null;
  finishedAt?: string | null;
  /** 传 null 表示任务没有进入核实阶段。 */
  verifiedAt?: number | null;
}): StageDurations {
  const elapsed = (from: number, to: number) => Math.max(0, to - from);
  const submit = input.submitMs ?? NaN;
  const created = input.createdAt ? Date.parse(input.createdAt) : NaN;
  const claimed = input.claimedAt ? Date.parse(input.claimedAt) : NaN;
  const executionStarted = input.executionStartedAt ? Date.parse(input.executionStartedAt) : NaN;
  const executionFinished = input.executionFinishedAt ? Date.parse(input.executionFinishedAt) : NaN;
  const finished = input.finishedAt ? Date.parse(input.finishedAt) : NaN;
  const verified = input.verifiedAt === undefined ? Date.now() : input.verifiedAt ?? NaN;
  const hasRunBounds = Number.isFinite(executionStarted) && Number.isFinite(executionFinished);
  const hasLegacyRunBounds = !Number.isFinite(executionStarted) && !Number.isFinite(executionFinished);
  return {
    ...(Number.isFinite(submit) ? { submitMs: Math.max(0, submit) } : {}),
    ...(Number.isFinite(created) && Number.isFinite(claimed) ? { queueMs: Math.max(0, claimed - created) } : {}),
    ...(Number.isFinite(claimed) && Number.isFinite(executionStarted) ? { claimMs: elapsed(claimed, executionStarted) } : {}),
    ...(hasRunBounds
      ? { runMs: elapsed(executionStarted, executionFinished) }
      : hasLegacyRunBounds && Number.isFinite(claimed) && Number.isFinite(finished)
        ? { runMs: elapsed(claimed, finished) }
        : {}),
    ...(Number.isFinite(executionFinished) && Number.isFinite(finished) ? { uploadMs: elapsed(executionFinished, finished) } : {}),
    ...(Number.isFinite(finished) && Number.isFinite(verified) ? { verifyMs: elapsed(finished, verified) } : {}),
  };
}
