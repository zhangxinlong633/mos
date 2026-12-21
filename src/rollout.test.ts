import { describe, expect, test } from "bun:test";
import { createRolloutPlan, executeRollout, type RolloutPlan } from "./rollout.ts";

describe("滚动升级状态机与熔断回滚", () => {
  test("全部节点依次排空、升级、自检通过后完成", async () => {
    const events: string[] = [];
    const saved: RolloutPlan[] = [];
    const plan = createRolloutPlan("r1", "n1", ["n1", "n2"], 1000);

    const out = await executeRollout(plan, {
      hooks: {
        drain: async (id, on) => { events.push(`drain:${id}:${on}`); },
        waitIdle: async (id) => { events.push(`idle:${id}`); },
        upgrade: async (id) => { events.push(`upgrade:${id}`); },
        verify: async (id) => { events.push(`verify:${id}`); return true; },
      },
      savePlan: async (p) => { saved.push(structuredClone(p)); },
      now: () => 2000,
    });

    expect(out.status).toBe("completed");
    expect(out.nodes.map((n) => n.state)).toEqual(["done", "done"]);
    expect(events).toEqual([
      "drain:n1:true", "idle:n1", "upgrade:n1", "verify:n1", "drain:n1:false",
      "drain:n2:true", "idle:n2", "upgrade:n2", "verify:n2", "drain:n2:false",
    ]);
    expect(saved.length).toBeGreaterThanOrEqual(4);
  });

  test("某节点自检失败时立即熔断、回滚该节点并中止后续节点", async () => {
    const events: string[] = [];
    const plan = createRolloutPlan("r2", "n1", ["n1", "n2", "n3"], 1000);

    const out = await executeRollout(plan, {
      hooks: {
        drain: async (id, on) => { events.push(`drain:${id}:${on}`); },
        waitIdle: async (id) => { events.push(`idle:${id}`); },
        upgrade: async (id) => { events.push(`upgrade:${id}`); },
        verify: async (id) => {
          events.push(`verify:${id}`);
          return id !== "n2";
        },
        rollback: async (id) => { events.push(`rollback:${id}`); },
      },
      savePlan: async () => {},
      now: () => 3000,
    });

    expect(out.status).toBe("aborted");
    expect(out.nodes[0].state).toBe("done");
    expect(out.nodes[1].state).toBe("rolled_back");
    expect(out.nodes[1].error).toContain("自检未通过");
    expect(out.nodes[2].state).toBe("aborted");
    expect(events).toContain("rollback:n2");
    expect(events).not.toContain("upgrade:n3");
  });
});
