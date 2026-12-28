import { expect, test } from "bun:test";
import { renderMetrics } from "./metrics.ts";

test("指标是 Prometheus 文本，含核心与扩展商业指标", () => {
  const text = renderMetrics({
    queueDepth: 3,
    running: 1,
    succeeded: 8,
    failed: 1,
    workersAlive: 2,
    workersBusy: 1,
    workersOffline: 0,
    workersMaxSkewMs: 42,
    storageOk: true,
    replicaShort: 0,
    s3dfsHealthMs: 28,
    tlsCertDaysLeft: 84,
    gatewayRssBytes: 65536000,
    gatewayUptimeSeconds: 3600,
  });
  expect(text).toContain("mos_queue_depth 3");
  expect(text).toContain("mos_storage_ok 1");
  expect(text).toContain("mos_s3dfs_health_ms 28");
  expect(text).toContain("mos_workers_offline 0");
  expect(text).toContain("mos_workers_max_skew_ms 42");
  expect(text).toContain("mos_tls_cert_days_left 84");
  expect(text).toContain("mos_gateway_rss_bytes 65536000");
  expect(text).toContain("mos_gateway_uptime_seconds 3600");
});

test("未提供的可选指标不输出 NaN 或多余行", () => {
  const text = renderMetrics({
    queueDepth: 0,
    running: 0,
    succeeded: 0,
    failed: 0,
    workersAlive: 1,
    workersBusy: 0,
    storageOk: true,
    replicaShort: 0,
  });
  expect(text).not.toContain("NaN");
  expect(text).not.toContain("mos_tls_cert_days_left");
});
