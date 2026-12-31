/** Prometheus 文本指标。值班和外部采集共用这一份。 */
export type MetricSample = {
  queueDepth: number;
  running: number;
  succeeded: number;
  failed: number;
  workersAlive: number;
  workersBusy: number;
  storageOk: boolean;
  replicaShort: number;
  s3dfsHealthMs?: number;
  workersOffline?: number;
  workersMaxSkewMs?: number;
  tlsCertDaysLeft?: number;
  gatewayRssBytes?: number;
  gatewayUptimeSeconds?: number;
  servicesDesired?: number;
  servicesHealthy?: number;
  servicesUnschedulable?: number;
  /** 0=normal, 1=yellow, 2=red-alert */
  fleetAlertLevel?: number;
};

function pushGauge(lines: string[], name: string, value: number | undefined) {
  if (typeof value !== "number" || !Number.isFinite(value)) return;
  lines.push(`# TYPE ${name} gauge`, `${name} ${value}`);
}

export function renderMetrics(sample: MetricSample): string {
  const lines: string[] = [];
  pushGauge(lines, "mos_queue_depth", sample.queueDepth);
  pushGauge(lines, "mos_running", sample.running);
  pushGauge(lines, "mos_succeeded", sample.succeeded);
  pushGauge(lines, "mos_failed", sample.failed);
  pushGauge(lines, "mos_workers_alive", sample.workersAlive);
  pushGauge(lines, "mos_workers_busy", sample.workersBusy);
  pushGauge(lines, "mos_workers_offline", sample.workersOffline);
  pushGauge(lines, "mos_workers_max_skew_ms", sample.workersMaxSkewMs);
  pushGauge(lines, "mos_storage_ok", sample.storageOk ? 1 : 0);
  pushGauge(lines, "mos_replica_short", sample.replicaShort);
  pushGauge(lines, "mos_s3dfs_health_ms", sample.s3dfsHealthMs);
  pushGauge(lines, "mos_tls_cert_days_left", sample.tlsCertDaysLeft);
  pushGauge(lines, "mos_gateway_rss_bytes", sample.gatewayRssBytes);
  pushGauge(lines, "mos_gateway_uptime_seconds", sample.gatewayUptimeSeconds);
  pushGauge(lines, "mos_services_desired", sample.servicesDesired);
  pushGauge(lines, "mos_services_healthy", sample.servicesHealthy);
  pushGauge(lines, "mos_services_unschedulable", sample.servicesUnschedulable);
  pushGauge(lines, "mos_fleet_alert_level", sample.fleetAlertLevel);
  return `${lines.join("\n")}\n`;
}
