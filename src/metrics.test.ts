import { expect, test } from "bun:test";
import { renderMetrics } from "./metrics.ts";

test("指标是 Prometheus 文本", () => {
  const text = renderMetrics({
    queueDepth: 3, running: 1, succeeded: 8, failed: 1, workersAlive: 2, workersBusy: 1, storageOk: true, replicaShort: 0,
  });
  expect(text).toContain("mos_queue_depth 3");
  expect(text).toContain("mos_storage_ok 1");
});
