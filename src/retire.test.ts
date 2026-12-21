import { describe, expect, test } from "bun:test";
import { safeRetireNode, type RetireReport } from "./retire.ts";

describe("机器安全退役编排", () => {
  test("在途任务清空且存储健康时，按 5 步完成安全退役", async () => {
    const events: string[] = [];
    const saved: RetireReport[] = [];
    let polls = 0;

    const report = await safeRetireNode(
      "worker-2",
      {
        drainWorker: async (id) => { events.push(`drainWorker:${id}`); },
        markDraining: async (id) => { events.push(`markDraining:${id}`); },
        activeJobs: async () => {
          polls += 1;
          return polls < 2 ? 1 : 0;
        },
        checkStorageHealth: async () => ({ ok: true }),
        revokeCredential: async (id) => { events.push(`revoke:${id}`); },
        markRetired: async (id) => { events.push(`retire:${id}`); },
        saveProgress: async (r) => { saved.push(structuredClone(r)); },
        sleep: async () => {},
        now: () => 1000,
      },
      { waitTimeoutMs: 5000, pollMs: 10 },
    );

    expect(report.completed).toBe(true);
    expect(report.steps.map((s) => s.step)).toEqual([
      "drain",
      "wait_idle",
      "check_storage",
      "revoke",
      "retire",
    ]);
    expect(events).toEqual([
      "drainWorker:worker-2",
      "markDraining:worker-2",
      "revoke:worker-2",
      "retire:worker-2",
    ]);
    expect(saved).toHaveLength(5);
  });

  test("存储健康检查不通过时安全阻塞，不吊销也不改退役状态", async () => {
    let revoked = false;
    let retired = false;

    const report = await safeRetireNode(
      "worker-3",
      {
        drainWorker: async () => {},
        markDraining: async () => {},
        activeJobs: async () => 0,
        checkStorageHealth: async () => ({ ok: false, reason: "仍有 3 个对象副本不足" }),
        revokeCredential: async () => { revoked = true; },
        markRetired: async () => { retired = true; },
        sleep: async () => {},
        now: () => 1000,
      },
      { waitTimeoutMs: 1000 },
    );

    expect(report.completed).toBe(false);
    expect(report.blockedReason).toContain("副本不足");
    expect(revoked).toBe(false);
    expect(retired).toBe(false);
  });

  test("在途任务超时时安全阻塞；加 force 可强制完成退役", async () => {
    let t = 0;
    const blocked = await safeRetireNode(
      "worker-4",
      {
        drainWorker: async () => {},
        markDraining: async () => {},
        activeJobs: async () => 2,
        checkStorageHealth: async () => ({ ok: true }),
        revokeCredential: async () => {},
        markRetired: async () => {},
        sleep: async () => { t += 100; },
        now: () => t,
      },
      { waitTimeoutMs: 150, pollMs: 50 },
    );
    expect(blocked.completed).toBe(false);
    expect(blocked.blockedReason).toContain("仍有 2 件任务");

    const forced = await safeRetireNode(
      "worker-4",
      {
        drainWorker: async () => {},
        markDraining: async () => {},
        activeJobs: async () => 2,
        checkStorageHealth: async () => ({ ok: false, reason: "磁盘异常" }),
        revokeCredential: async () => {},
        markRetired: async () => {},
        sleep: async () => {},
        now: () => 1000,
      },
      { waitTimeoutMs: 10, force: true },
    );
    expect(forced.completed).toBe(true);
    expect(forced.forced).toBe(true);
  });
});
