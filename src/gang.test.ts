import { describe, expect, test } from "bun:test";
import type { Node, Program } from "./place.ts";
import { newGangId, planGangPlacement, rollbackGangSubmissions } from "./gang.ts";

const gpuProg: Program = {
  name: "dist-train",
  os: "linux",
  arch: "amd64",
  command: ["train"],
  resources: { cpu: 4, memoryMiB: 8192, gpu: 1 },
};

describe("成组调度（Gang Scheduling）", () => {
  test("扣除已有负载与组内已分配槽位，缺一台空闲就不开跑", () => {
    const nodes: Node[] = [
      { id: "g1", os: "linux", arch: "amd64", wasm: false, capacity: { cpu: 8, memoryMiB: 16384, gpu: 1 }, load: { active: 0, slots: 1 } },
      { id: "g2", os: "linux", arch: "amd64", wasm: false, capacity: { cpu: 8, memoryMiB: 16384, gpu: 1 }, load: { active: 1, slots: 1 } },
    ];
    const fail = planGangPlacement([gpuProg, gpuProg], nodes);
    expect(fail.ok).toBe(false);
    if (!fail.ok) {
      expect(fail.failedIndex).toBe(1);
      expect(fail.reason).toContain("一件都不开跑");
    }

    const freeNodes = nodes.map((n) => ({ ...n, load: { active: 0, slots: 1 } }));
    const ok = planGangPlacement([gpuProg, gpuProg], freeNodes);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.assignments.map((a) => a.nodeId).sort()).toEqual(["g1", "g2"]);
    }
  });

  test("单机多槽位按剩余 GPU 余量扣减，防止超卖", () => {
    const node: Node = {
      id: "g1",
      os: "linux",
      arch: "amd64",
      wasm: false,
      capacity: { cpu: 16, memoryMiB: 32768, gpu: 2 },
      remaining: { cpu: 16, memoryMiB: 32768, gpu: 1 },
      load: { active: 0, slots: 4 },
    };
    const res = planGangPlacement([gpuProg, gpuProg], [node]);
    expect(res.ok).toBe(false);
  });

  test("中途失败时回滚取消已受理成员", async () => {
    const cancelled: string[] = [];
    const out = await rollbackGangSubmissions(["j1", "j2", "j3"], async (id) => {
      if (id === "j2") throw new Error("timeout");
      cancelled.push(id);
    });
    expect(cancelled).toEqual(["j1", "j3"]);
    expect(out.cancelled).toEqual(["j1", "j3"]);
    expect(out.failed).toEqual([{ id: "j2", error: "timeout" }]);
    expect(newGangId(1000)).toMatch(/^gang-/);
  });
});
