import { describe, expect, test } from "bun:test";
import { JobStore } from "../deps/stardust/packages/core/src/coord/store.ts";
import { MemoryObjectStore } from "../deps/stardust/packages/core/src/s3/store.ts";
import { parseSubmit } from "../deps/stardust/packages/core/src/api/validate.ts";
import { explain, fits, select, type Node, type Program } from "./place.ts";
import { nodeFromWorker, taskLabel, workerLabels } from "./task-placement.ts";
import { hostCapacity } from "./resources.ts";
import { businessIdempotencyKey } from "./idempotency.ts";

const large: Node = {
  id: "big", os: "linux", arch: "amd64", wasm: false,
  capacity: { cpu: 64, memoryMiB: 524288, gpu: 8 },
};
const program: Program = {
  name: "work", os: "any", arch: "any", command: ["echo", "ok"],
  resources: { cpu: 16, memoryMiB: 131072, gpu: 4 },
};

describe("资源派发", () => {
  test("默认没有 GPU；容量可下调，不能超报 CPU 和内存", () => {
    expect(hostCapacity({}).gpu).toBe(0);
    expect(hostCapacity({ MOS_CPU: "1", MOS_MEMORY_MIB: "256", MOS_GPU: "0" }))
      .toEqual({ cpu: 1, memoryMiB: 256, gpu: 0 });
    expect(() => hostCapacity({ MOS_GPU: "2" })).toThrow(/MOS_GPU/);
    expect(() => hostCapacity({ MOS_CPU: "999999999" })).toThrow(/MOS_CPU/);
    expect(() => hostCapacity({ MOS_MEMORY_MIB: "0" })).toThrow(/MOS_MEMORY_MIB/);
    expect(() => hostCapacity({ MOS_GPU: "1.5" })).toThrow(/MOS_GPU/);
  });

  test("自动幂等键区分资源和时限，不受字段顺序和工人规格影响", () => {
    const job = { program: "compute", resources: { cpu: 2, gpu: 1 } };
    const key = businessIdempotencyKey(job);
    expect(businessIdempotencyKey({ ...job, resources: { gpu: 1, cpu: 2 } })).toBe(key);
    expect(businessIdempotencyKey({ ...job, resources: { cpu: 2 } })).not.toBe(key);
    expect(businessIdempotencyKey({ ...job, timeoutSec: 60 })).not.toBe(key);
  });

  test("逐项比较，不能拼凑多台机器，未上报不当作有容量", () => {
    const small = [{ cpu: 15 }, { memoryMiB: 131071 }, { gpu: 3 }].map((change) =>
      ({ ...large, capacity: { ...large.capacity!, ...change } }));
    expect(select(program, small)).toBeNull();
    expect(fits(program, { ...large, capacity: undefined })).toBe(false);
    expect(explain(program, small)).toContain("gpu=4");
    expect(fits(program, large)).toBe(true);
    expect(fits({ ...program, runtime: "wasm" }, large)).toBe(false);
    expect(fits({ ...program, os: "darwin" }, large)).toBe(false);
  });

  test("非法或拼错的约束不能静默退化为普通任务", () => {
    for (const resources of [{}, null, [], { cpu: -1 }, { gpu: "8" }, { memoryMiB: 1.5 }, { gpu: 1, gpus: 2 }]) {
      expect(() => explain({ ...program, resources } as Program, [])).toThrow(/resources/);
    }
    expect(() => taskLabel(program)).toThrow();
  });

  test("心跳可还原精确容量；过期、排空工人不参与，旧工人仍能跑普通任务", () => {
    const beat = { id: large.id, labels: workerLabels(large) };
    expect(nodeFromWorker(beat)).toEqual(large);
    expect(nodeFromWorker({ ...beat, drain: true })).toBeNull();
    expect(nodeFromWorker({ ...beat, stale: true })).toBeNull();
    const old = { ...large, capacity: undefined };
    expect(workerLabels(old)).toContain(taskLabel({ name: "old" }));
    expect(workerLabels(old)).not.toContain(taskLabel(program, large));
  });

  test("stardust 实际领取时不能被同架构小机器抢走，同规格可以接替", async () => {
    const label = taskLabel(program, large);
    const input = parseSubmit({ command: program.command, label, idempotencyKey: "resources" });
    for (const [node, allowed] of [
      [{ ...large, capacity: { ...large.capacity!, gpu: 1 } }, false],
      [{ ...large, id: "other" }, true],
      [{ ...large, arch: "arm64" }, false],
    ] as const) {
      const jobs = new JobStore({ objects: new MemoryObjectStore(), bucket: "stardust", labels: workerLabels(node) });
      await jobs.open();
      await jobs.submit(input);
      expect(Boolean(await jobs.claim(node.id))).toBe(allowed);
    }
  });
});
