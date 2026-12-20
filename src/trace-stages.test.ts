import { expect, test } from "bun:test";
import { stageDurations } from "./trace-stages.ts";
import { planPlacement } from "./task-placement.ts";
import type { Node, Program } from "./place.ts";

test("阶段耗时按提交、领取、结束拆开", () => {
  const stages = stageDurations({
    createdAt: "2026-01-01T00:00:00.000Z",
    claimedAt: "2026-01-01T00:00:02.000Z",
    finishedAt: "2026-01-01T00:00:05.000Z",
    verifiedAt: Date.parse("2026-01-01T00:00:06.000Z"),
  });
  expect(stages).toEqual({ queueMs: 2000, runMs: 3000, verifyMs: 1000 });
});

test("六个阶段分别计时，慢在上传时不会算进执行", () => {
  const stages = stageDurations({
    submitMs: 120,
    createdAt: "2026-01-01T00:00:00.000Z",
    claimedAt: "2026-01-01T00:00:02.000Z",
    executionStartedAt: "2026-01-01T00:00:02.500Z",
    executionFinishedAt: "2026-01-01T00:00:05.000Z",
    finishedAt: "2026-01-01T00:00:08.000Z",
    verifiedAt: Date.parse("2026-01-01T00:00:09.250Z"),
  });
  expect(stages).toEqual({ submitMs: 120, queueMs: 2000, claimMs: 500, runMs: 2500, uploadMs: 3000, verifyMs: 1250 });
});

test("旧任务只有领取和结束时间时仍给出三段耗时", () => {
  const stages = stageDurations({
    createdAt: "2026-01-01T00:00:00.000Z",
    claimedAt: "2026-01-01T00:00:01.000Z",
    finishedAt: "2026-01-01T00:00:04.000Z",
    verifiedAt: Date.parse("2026-01-01T00:00:05.000Z"),
  });
  expect(stages).toEqual({ queueMs: 1000, runMs: 3000, verifyMs: 1000 });
});

test("有输入副本时优先派到存着副本的机器", () => {
  const program: Program = { name: "copy", os: "linux", arch: "amd64", command: ["true"] };
  const nodes: Node[] = [
    { id: "far", os: "linux", arch: "amd64", wasm: false, block: "block2" },
    { id: "near", os: "linux", arch: "amd64", wasm: false, block: "block1" },
  ];
  const plan = planPlacement(program, nodes, "k", {}, ["block1"]);
  expect(plan.workers[0]?.id).toBe("near");
});
