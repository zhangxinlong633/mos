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
};

export function renderMetrics(sample: MetricSample): string {
  const lines = [
    "# TYPE mos_queue_depth gauge",
    `mos_queue_depth ${sample.queueDepth}`,
    "# TYPE mos_running gauge",
    `mos_running ${sample.running}`,
    "# TYPE mos_succeeded gauge",
    `mos_succeeded ${sample.succeeded}`,
    "# TYPE mos_failed gauge",
    `mos_failed ${sample.failed}`,
    "# TYPE mos_workers_alive gauge",
    `mos_workers_alive ${sample.workersAlive}`,
    "# TYPE mos_workers_busy gauge",
    `mos_workers_busy ${sample.workersBusy}`,
    "# TYPE mos_storage_ok gauge",
    `mos_storage_ok ${sample.storageOk ? 1 : 0}`,
    "# TYPE mos_replica_short gauge",
    `mos_replica_short ${sample.replicaShort}`,
  ];
  return `${lines.join("\n")}\n`;
}
