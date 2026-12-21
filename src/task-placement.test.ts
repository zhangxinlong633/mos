import { describe, expect, test } from "bun:test";
import { JobStore } from "../deps/stardust/packages/core/src/coord/store.ts";
import { MemoryObjectStore } from "../deps/stardust/packages/core/src/s3/store.ts";
import { fits, type Node, type Program } from "./place.ts";
import { averageDurationByNode, capToApproved, capacityMismatches, nodeFromWorker, planPlacement, taskLabel, workerLabels } from "./task-placement.ts";

const linux: Node = { id: "w-linux", os: "linux", arch: "amd64", wasm: false };

describe("任务能力标签", () => {
  test("系统与 CPU 只在匹配的工人标签上相交", () => {
    const labels = new Set(workerLabels(linux));
    const nativeLinux = { name: "a", os: "linux", arch: "amd64", command: ["a"] } satisfies Program;
    const nativeAny = { name: "b", os: "any", arch: "any", command: ["b"] } satisfies Program;
    const mac = { name: "c", os: "darwin", arch: "arm64", command: ["c"] } satisfies Program;
    expect(labels.has(taskLabel(nativeLinux))).toBe(true);
    expect(labels.has(taskLabel(nativeAny))).toBe(true);
    expect(labels.has(taskLabel(mac))).toBe(false);
  });

  test("Wasm 标签只有明确开启的节点才有", () => {
    const wasm = { name: "w", os: "any", arch: "any", runtime: "wasm", command: ["w"] } satisfies Program;
    expect(new Set(workerLabels(linux)).has(taskLabel(wasm))).toBe(false);
    expect(new Set(workerLabels({ ...linux, wasm: true })).has(taskLabel(wasm))).toBe(true);
  });

  test("标签交集与 Mos 的 fits 规则一致", () => {
    const node = { ...linux, wasm: true };
    const labels = new Set(workerLabels(node));
    const programs: Program[] = [
      { name: "a", os: "linux", arch: "any", command: ["a"] },
      { name: "b", os: "any", arch: "amd64", command: ["b"] },
      { name: "c", os: "darwin", arch: "any", command: ["c"] },
      { name: "d", os: "any", arch: "any", runtime: "wasm", command: ["d"] },
    ];
    for (const program of programs) expect(labels.has(taskLabel(program))).toBe(fits(program, node));
  });

  test("在线工人的 Mos 标签可以还原节点能力", () => {
    expect(nodeFromWorker({ id: "w1", labels: workerLabels({ ...linux, wasm: true }) }))
      .toEqual({ ...linux, id: "w1", wasm: true });
    expect(nodeFromWorker({ id: "old", labels: ["gpu"] })).toBeNull();
    expect(nodeFromWorker({ id: "gone", stale: true, labels: workerLabels(linux) })).toBeNull();
  });

  test("stardust 只会把任务领给能力标签匹配的工人", async () => {
    const jobs = new JobStore({
      objects: new MemoryObjectStore(),
      bucket: "stardust",
      labels: workerLabels(linux),
    });
    await jobs.open();
    const base = {
      shell: "true",
      command: null,
      program: null,
      args: [],
      llm: null,
      env: {},
      timeoutSec: 30,
      maxAttempts: 1,
      visibilityTimeoutSec: 30,
      payloadText: null,
    };
    const right = await jobs.submit({
      ...base,
      idempotencyKey: "right",
      label: taskLabel({ name: "right", os: "linux", arch: "amd64", command: ["true"] }),
    });
    const wrong = await jobs.submit({
      ...base,
      idempotencyKey: "wrong-os",
      label: taskLabel({ name: "wrong", os: "darwin", arch: "arm64", command: ["true"] }),
    });
    expect((await jobs.claim("linux-worker"))?.job.id).toBe(right.job.id);
    expect(await jobs.claim("linux-worker")).toBeNull();
    expect((await jobs.get(wrong.job.id))?.status).toBe("queued");
  });
});

describe("核定容量", () => {
  const node: Node = { id: "g1", os: "linux", arch: "x64", wasm: false, capacity: { cpu: 8, memoryMiB: 16384, gpu: 8 } };
  test("派发按核定值计，逐项取较小者；没有核定值时原样", () => {
    expect(capToApproved(node, { cpu: 16, memoryMiB: 16384, gpu: 0 }).capacity).toEqual({ cpu: 8, memoryMiB: 16384, gpu: 0 });
    expect(capToApproved(node, undefined)).toBe(node);
  });

  test("挑出上报和核定不符的在线工人", () => {
    const workers = [
      { id: "g1", labels: workerLabels(node) },
      { id: "g2", labels: workerLabels({ ...node, id: "g2", capacity: { cpu: 8, memoryMiB: 16384, gpu: 0 } }) },
      { id: "g3", stale: true, labels: workerLabels({ ...node, id: "g3" }) },
    ];
    const approved = new Map([
      ["g1", { cpu: 8, memoryMiB: 16384, gpu: 0 }],
      ["g2", { cpu: 8, memoryMiB: 16384, gpu: 0 }],
      ["g3", { cpu: 8, memoryMiB: 16384, gpu: 0 }],
    ]);
    expect(capacityMismatches(workers, approved)).toEqual([
      { id: "g1", reported: { cpu: 8, memoryMiB: 16384, gpu: 8 }, approved: { cpu: 8, memoryMiB: 16384, gpu: 0 } },
    ]);
  });
});

describe("分层派发：数据就近、空闲与历史耗时优先", () => {
  const gpuProg: Program = {
    name: "train", os: "linux", arch: "amd64", command: ["train"],
    resources: { cpu: 4, memoryMiB: 8192, gpu: 1 },
  };
  const nearNode: Node = {
    id: "n-near", os: "linux", arch: "amd64", wasm: false, block: "block-near",
    capacity: { cpu: 8, memoryMiB: 16384, gpu: 1 }, load: { active: 0, slots: 2 },
  };
  const farNode: Node = {
    id: "n-far", os: "linux", arch: "amd64", wasm: false, block: "block-far",
    capacity: { cpu: 16, memoryMiB: 32768, gpu: 2 }, load: { active: 0, slots: 2 },
  };
  const busyNode: Node = {
    id: "n-busy", os: "linux", arch: "amd64", wasm: false, block: "block-other",
    capacity: { cpu: 32, memoryMiB: 65536, gpu: 4 }, load: { active: 2, slots: 2 },
  };

  test("资源任务优先选数据就近节点，不被哈希打散到远端规格", () => {
    for (let i = 0; i < 20; i += 1) {
      const plan = planPlacement(gpuProg, [farNode, nearNode], `key-${i}`, {}, ["block-near"]);
      expect(plan.label).toBe(taskLabel(gpuProg, nearNode));
      expect(plan.nearMatched).toBe(1);
    }
  });

  test("资源任务优先选空闲节点，不把任务派去满载规格", () => {
    for (let i = 0; i < 20; i += 1) {
      const plan = planPlacement(gpuProg, [busyNode, farNode], `key-${i}`);
      expect(plan.label).toBe(taskLabel(gpuProg, farNode));
    }
  });

  test("同为就近或空闲时，显著更慢的节点不进入优选层", () => {
    const fast = { ...nearNode, id: "fast", block: undefined };
    const slow = { ...farNode, id: "slow", block: undefined };
    const durations = averageDurationByNode([
      { program: "train", node: "fast", durationMs: 1000, state: "succeeded" },
      { program: "train", node: "slow", durationMs: 5000, state: "succeeded" },
      { program: "train", node: "slow", durationMs: 100, state: "failed" },
    ], "train");
    expect(durations).toEqual({ fast: 1000, slow: 5000 });
    for (let i = 0; i < 20; i += 1) {
      const plan = planPlacement(gpuProg, [slow, fast], `key-${i}`, durations);
      expect(plan.label).toBe(taskLabel(gpuProg, fast));
    }
  });
});
