import { expect, test } from "bun:test";
import { reservedNeed } from "./reserve.ts";
import { fits, type Node, type Program } from "./place.ts";
import { allocateGpus, gpuCount, releaseGpus } from "../deps/stardust/packages/core/src/isolate/gpu.ts";
import { replicasOf, type QueuePeer } from "../deps/stardust/packages/core/src/queue/chord.ts";

test("预留把更大任务占住的核数加总", () => {
  expect(reservedNeed([
    { id: "a", namespace: "mos", cpu: 8, gpu: 1, until: Date.now() + 1000 },
    { id: "b", namespace: "mos", cpu: 2, until: Date.now() + 1000 },
  ])).toEqual({ cpu: 10, gpu: 1 });
});

test("实时余量不够时不合", () => {
  const node: Node = {
    id: "w", os: "linux", arch: "amd64", wasm: false,
    capacity: { cpu: 8, memoryMiB: 8192, gpu: 0 },
    remaining: { cpu: 2, memoryMiB: 8192, gpu: 0 },
  };
  const program: Program = { name: "w", os: "linux", arch: "amd64", command: ["true"], resources: { cpu: 4 } };
  expect(fits(program, node)).toBe(false);
});

test("GPU 分配给出不同编号", () => {
  const prev = process.env.STARDUST_GPU;
  process.env.STARDUST_GPU = "4";
  try {
    expect(gpuCount()).toBe(4);
    const a = allocateGpus(1);
    const b = allocateGpus(1);
    expect(a).toEqual([0]);
    expect(b).toEqual([1]);
    releaseGpus(a ?? []);
    releaseGpus(b ?? []);
  } finally {
    if (prev === undefined) delete process.env.STARDUST_GPU;
    else process.env.STARDUST_GPU = prev;
  }
});

test("队列副本数可配到 3", () => {
  const peers: QueuePeer[] = [
    { id: "a", url: "http://a" },
    { id: "b", url: "http://b" },
    { id: "c", url: "http://c" },
  ];
  const prev = process.env.STARDUST_QUEUE_REPLICAS;
  process.env.STARDUST_QUEUE_REPLICAS = "3";
  try {
    expect(replicasOf(peers, "ule/rt").length).toBe(2);
  } finally {
    if (prev === undefined) delete process.env.STARDUST_QUEUE_REPLICAS;
    else process.env.STARDUST_QUEUE_REPLICAS = prev;
  }
});
