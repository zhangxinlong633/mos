/**
 * 机器安全退役编排（4.4）：
 * 按顺序执行 5 步：
 * 1. drain：排空工人并把成员标为排空中；
 * 2. wait_idle：等待正在跑的任务结束（超时且未指定 force 时安全中止）；
 * 3. check_storage：确认 s3dfs 存储健康且无丢失/不安全副本（未指定 force 时阻塞）；
 * 4. revoke：吊销节点凭证（开启认证时）；
 * 5. retire：把成员表状态改为已退役并记录进度与审计。
 */

export type RetireStepName = "drain" | "wait_idle" | "check_storage" | "revoke" | "retire";

export type RetireStepRecord = {
  step: RetireStepName;
  ok: boolean;
  at: number;
  detail?: string;
};

export type RetireReport = {
  nodeId: string;
  completed: boolean;
  forced: boolean;
  steps: RetireStepRecord[];
  blockedReason?: string;
};

export type RetireDeps = {
  drainWorker(nodeId: string): Promise<void>;
  markDraining(nodeId: string): Promise<void>;
  activeJobs(nodeId: string): Promise<number>;
  checkStorageHealth(nodeId: string): Promise<{ ok: boolean; reason?: string }>;
  revokeCredential(nodeId: string): Promise<void>;
  markRetired(nodeId: string): Promise<void>;
  saveProgress?: (report: RetireReport) => Promise<void>;
  audit?: (entry: {
    action: string;
    target: string;
    ok: boolean;
    detail?: Record<string, unknown>;
    error?: string;
  }) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

export async function safeRetireNode(
  nodeId: string,
  deps: RetireDeps,
  opts: { waitTimeoutMs?: number; pollMs?: number; force?: boolean } = {},
): Promise<RetireReport> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const waitTimeoutMs = opts.waitTimeoutMs ?? 30_000;
  const pollMs = opts.pollMs ?? 500;
  const forced = opts.force === true;

  const report: RetireReport = {
    nodeId,
    completed: false,
    forced,
    steps: [],
  };

  async function record(step: RetireStepName, ok: boolean, detail?: string) {
    report.steps.push({ step, ok, at: now(), ...(detail ? { detail } : {}) });
    await deps.saveProgress?.(report);
  }

  // 1. 排空
  await deps.drainWorker(nodeId);
  await deps.markDraining(nodeId);
  await record("drain", true, "已排空领取并标记成员为排空中");

  // 2. 等待在途任务结束
  const deadline = now() + waitTimeoutMs;
  let waitedMs = 0;
  let active = await deps.activeJobs(nodeId);
  while (active > 0 && now() < deadline && waitedMs < waitTimeoutMs) {
    await sleep(pollMs);
    waitedMs += Math.max(1, pollMs);
    active = await deps.activeJobs(nodeId);
  }
  if (active > 0 && !forced) {
    const reason = `节点 ${nodeId} 仍有 ${active} 件任务未结束，安全退役中止（可稍后重试或加 --force 强制退役）。`;
    await record("wait_idle", false, reason);
    report.blockedReason = reason;
    await deps.audit?.({
      action: "member.safe_retire",
      target: `member/${nodeId}`,
      ok: false,
      error: reason,
      detail: { steps: report.steps },
    });
    return report;
  }
  await record("wait_idle", true, active > 0 ? `强制跳过仍有 ${active} 件在途任务` : "在途任务已清空");

  // 3. 存储副本健康检查
  const storage = await deps.checkStorageHealth(nodeId);
  if (!storage.ok && !forced) {
    const reason = storage.reason || `节点 ${nodeId} 退役前存储健康检查未通过，安全退役中止。`;
    await record("check_storage", false, reason);
    report.blockedReason = reason;
    await deps.audit?.({
      action: "member.safe_retire",
      target: `member/${nodeId}`,
      ok: false,
      error: reason,
      detail: { steps: report.steps },
    });
    return report;
  }
  await record("check_storage", true, storage.ok ? "存储与副本健康" : `强制跳过存储告警：${storage.reason ?? "未就绪"}`);

  // 4. 吊销节点凭证
  await deps.revokeCredential(nodeId);
  await record("revoke", true, "节点凭证已吊销");

  // 5. 标记成员已退役
  await deps.markRetired(nodeId);
  await record("retire", true, "成员状态已改为已退役");

  report.completed = true;
  await deps.audit?.({
    action: "member.safe_retire",
    target: `member/${nodeId}`,
    ok: true,
    detail: { forced, steps: report.steps },
  });
  return report;
}
