/**
 * 滚动升级状态机与失败熔断回滚（4.1）：
 * 逐台推进 pending → draining → upgrading → verifying → done，
 * 任一台升级或自检失败立即熔断停止后续节点，并执行回滚与恢复领取。
 */

export type RolloutNodeState =
  | "pending"
  | "draining"
  | "upgrading"
  | "verifying"
  | "done"
  | "failed"
  | "rolled_back"
  | "aborted";

export type RolloutNodeStatus = {
  id: string;
  state: RolloutNodeState;
  startedAt?: number;
  finishedAt?: number;
  error?: string;
};

export type RolloutPlan = {
  id: string;
  createdAt: number;
  updatedAt: number;
  initiator: string;
  status: "running" | "completed" | "aborted";
  nodes: RolloutNodeStatus[];
};

export type RolloutNodeHooks = {
  drain(nodeId: string, on: boolean): Promise<void>;
  waitIdle(nodeId: string): Promise<void>;
  upgrade(nodeId: string): Promise<void>;
  verify(nodeId: string): Promise<boolean>;
  rollback?: (nodeId: string) => Promise<void>;
};

export type RolloutDeps = {
  hooks: RolloutNodeHooks;
  savePlan(plan: RolloutPlan): Promise<void>;
  audit?: (entry: {
    action: string;
    target: string;
    ok: boolean;
    detail?: Record<string, unknown>;
    error?: string;
  }) => Promise<void>;
  now?: () => number;
};

export function createRolloutPlan(id: string, initiator: string, memberIds: string[], now = Date.now()): RolloutPlan {
  return {
    id,
    createdAt: now,
    updatedAt: now,
    initiator,
    status: "running",
    nodes: memberIds.map((nodeId) => ({ id: nodeId, state: "pending" })),
  };
}

/**
 * 按顺序逐台执行滚动升级。
 * 一旦某台失败，立即熔断：尝试回滚当前节点，未开始的节点标为 aborted，绝不带病继续升级下一台。
 */
export async function executeRollout(plan: RolloutPlan, deps: RolloutDeps): Promise<RolloutPlan> {
  const now = deps.now ?? Date.now;
  const current: RolloutPlan = {
    ...plan,
    nodes: plan.nodes.map((n) => ({ ...n })),
  };

  async function persist(node?: RolloutNodeStatus) {
    current.updatedAt = now();
    if (node && !node.startedAt) node.startedAt = current.updatedAt;
    await deps.savePlan(current);
  }

  await persist();

  for (let i = 0; i < current.nodes.length; i += 1) {
    const node = current.nodes[i];
    if (node.state === "done") continue;

    try {
      node.state = "draining";
      node.startedAt = now();
      await persist(node);
      await deps.hooks.drain(node.id, true);
      await deps.hooks.waitIdle(node.id);

      node.state = "upgrading";
      await persist(node);
      await deps.hooks.upgrade(node.id);

      node.state = "verifying";
      await persist(node);
      const ok = await deps.hooks.verify(node.id);
      if (!ok) {
        throw new Error(`节点 ${node.id} 升级后自检未通过`);
      }

      await deps.hooks.drain(node.id, false);
      node.state = "done";
      node.finishedAt = now();
      await persist(node);
      await deps.audit?.({
        action: "rollout.node",
        target: `node/${node.id}`,
        ok: true,
        detail: { rolloutId: current.id },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      node.state = "failed";
      node.error = message;
      node.finishedAt = now();

      if (deps.hooks.rollback) {
        try {
          await deps.hooks.rollback(node.id);
          await deps.hooks.drain(node.id, false).catch(() => {});
          node.state = "rolled_back";
        } catch (rbErr) {
          node.error = `${message}；回滚也失败：${rbErr instanceof Error ? rbErr.message : String(rbErr)}`;
        }
      }

      // 熔断：中止后续尚未开始的节点
      for (let j = i + 1; j < current.nodes.length; j += 1) {
        if (current.nodes[j].state === "pending") {
          current.nodes[j].state = "aborted";
        }
      }
      current.status = "aborted";
      await persist(node);

      await deps.audit?.({
        action: "rollout.abort",
        target: `node/${node.id}`,
        ok: false,
        error: node.error,
        detail: { rolloutId: current.id, nodeState: node.state },
      });
      return current;
    }
  }

  current.status = "completed";
  await persist();
  return current;
}
