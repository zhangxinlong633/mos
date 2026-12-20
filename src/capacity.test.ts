import { expect, test } from "bun:test";
import { capacityOverview } from "./capacity.ts";
import { workerLabels } from "./task-placement.ts";

test("容量总览按规格分开在线和满载", () => {
  const labels = workerLabels({
    id: "w1", os: "darwin", arch: "arm64", wasm: false,
    capacity: { cpu: 8, memoryMiB: 8192, gpu: 0 },
  });
  const rows = capacityOverview([
    { id: "w1", labels, active: 1, slots: 1 },
    { id: "w2", labels, stale: true },
  ]);
  expect(rows[0]?.online).toBe(1);
  expect(rows[0]?.busy).toBe(1);
  expect(rows[0]?.registered).toBe(2);
});
