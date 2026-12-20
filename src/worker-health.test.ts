import { describe, expect, test } from "bun:test";
import type { Node, Program } from "./place.ts";
import { nodeFromWorker, planPlacement, workerLabels } from "./task-placement.ts";
import { summarizeWorkers } from "./worker-health.ts";

const gpuNode: Node = {
  id: "gpu-1", os: "linux", arch: "amd64", wasm: false,
  capacity: { cpu: 32, memoryMiB: 262144, gpu: 1 },
};
const program: Program = {
  name: "train", os: "linux", arch: "amd64", command: ["true"],
  resources: { gpu: 1 },
};

describe("满载和离线分开", () => {
  test("心跳里的占用还原到节点", () => {
    const node = nodeFromWorker({ id: "gpu-1", labels: workerLabels(gpuNode), active: 1, slots: 1 });
    expect(node?.load).toEqual({ active: 1, slots: 1 });
  });

  test("同规格都在满载时可以提交，并说明会排队", () => {
    const nodes = ["gpu-1", "gpu-2"].map((id) => nodeFromWorker({ id, labels: workerLabels({ ...gpuNode, id }), active: 1, slots: 1 })!);
    const plan = planPlacement(program, nodes, "k");
    expect(plan.label).not.toBeNull();
    expect(plan.claimable).toBe(2);
    expect(plan.busy).toBe(2);
    expect(plan.note).toContain("满载");
  });

  test("有空闲时不提示排队", () => {
    const nodes = [nodeFromWorker({ id: "gpu-1", labels: workerLabels(gpuNode), active: 0, slots: 1 })!];
    const plan = planPlacement(program, nodes, "k");
    expect(plan.busy).toBe(0);
    expect(plan.note).toBeNull();
  });
});

describe("工人汇总", () => {
  test("分出在线、满载、离线、排空，并挑出时钟偏差过大的机器", () => {
    const summary = summarizeWorkers([
      { id: "a", active: 0, slots: 2, skewMs: 200 },
      { id: "b", active: 2, slots: 2, skewMs: -7000 },
      { id: "c", stale: true, skewMs: 90_000 },
      { id: "d", drain: true },
    ]);
    expect(summary).toMatchObject({ total: 4, online: 2, busy: 1, offline: 1, draining: 1 });
    expect(summary.skewed).toEqual([{ id: "b", skewMs: -7000 }]);
  });

  test("没上报偏差的旧工人不算偏差", () => {
    expect(summarizeWorkers([{ id: "old" }]).skewed).toEqual([]);
  });

  test("心跳迟到和离线分开", () => {
    const summary = summarizeWorkers([
      { id: "late", late: true, stale: false },
      { id: "gone", stale: true },
    ]);
    expect(summary).toMatchObject({ late: 1, offline: 1, online: 0 });
  });

  test("心跳没通过节点认证的算离线，并带上原因", () => {
    const summary = summarizeWorkers([
      { id: "ok" },
      { id: "x", stale: true, authError: "x 已被吊销" },
      { id: "gone", stale: true },
    ]);
    expect(summary).toMatchObject({ online: 1, offline: 2 });
    expect(summary.unverified).toEqual([{ id: "x", reason: "x 已被吊销" }]);
  });
});
