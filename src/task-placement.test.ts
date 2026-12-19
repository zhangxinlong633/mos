import { describe, expect, test } from "bun:test";
import { JobStore } from "../deps/stardust/packages/core/src/coord/store.ts";
import { MemoryObjectStore } from "../deps/stardust/packages/core/src/s3/store.ts";
import { fits, type Node, type Program } from "./place.ts";
import { nodeFromWorker, taskLabel, workerLabels } from "./task-placement.ts";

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
