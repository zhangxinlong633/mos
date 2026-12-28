import { describe, expect, test } from "bun:test";
import { diffAlerts, evaluateAlerts, parseLinuxMeminfo, type AlertObservation } from "./alert-state.ts";

const healthy: AlertObservation = {
  recordOk: true,
  storageOk: true,
  storageLost: 0,
  stardustOk: true,
  offlineWorkers: [],
  skewedWorkers: [],
  unverifiedWorkers: [],
};

describe("告警判定", () => {
  test("健康时没有告警", () => {
    expect(evaluateAlerts(healthy)).toEqual([]);
  });

  test("掉线、丢对象、积压、证书快过期都会报，键稳定", () => {
    const keys = evaluateAlerts({
      ...healthy,
      storageLost: 2,
      offlineWorkers: ["gpu-02"],
      queued: 900,
      queueLimit: 500,
      tlsDaysLeft: 2,
    }).map((a) => a.key);
    expect(keys).toEqual(["storage.lost", "worker.offline.gpu-02", "queue.backlog", "tls.expiry"]);
  });

  test("主机内存过高与磁盘空间不足触发对应级别告警", () => {
    const warn = evaluateAlerts({ ...healthy, memUsedPct: 87.5, diskFreePct: 8.2 });
    expect(warn.map((a) => [a.key, a.severity])).toEqual([
      ["host.mem", "warning"],
      ["host.disk", "warning"],
    ]);
    const crit = evaluateAlerts({ ...healthy, memUsedPct: 95.1, diskFreePct: 3.4 });
    expect(crit.map((a) => [a.key, a.severity])).toEqual([
      ["host.mem", "critical"],
      ["host.disk", "critical"],
    ]);
    expect(evaluateAlerts({ ...healthy, memUsedPct: 50, diskFreePct: 40 })).toEqual([]);
  });

  test("解析 Linux /proc/meminfo 按 MemAvailable 计算使用率", () => {
    const pct = parseLinuxMeminfo("MemTotal:       16000000 kB\nMemFree:         1000000 kB\nMemAvailable:   12000000 kB\n");
    expect(pct).toBeCloseTo(25, 2);
  });
});

describe("告警去重", () => {
  const down = evaluateAlerts({ ...healthy, offlineWorkers: ["w1"] });

  test("第一次出现发告警，持续期间不重复，超过提醒间隔再提醒一次", () => {
    const first = diffAlerts({}, down, 0, 60_000);
    expect(first.fire.map((a) => a.key)).toEqual(["worker.offline.w1"]);
    const again = diffAlerts(first.next, down, 30_000, 60_000);
    expect(again.fire).toEqual([]);
    expect(again.remind).toEqual([]);
    const later = diffAlerts(again.next, down, 61_000, 60_000);
    expect(later.remind.map((a) => a.key)).toEqual(["worker.offline.w1"]);
    expect(later.next["worker.offline.w1"]?.since).toBe(0);
  });

  test("恢复时发一次恢复通知，之后清空", () => {
    const first = diffAlerts({}, down, 0, 60_000);
    const ok = diffAlerts(first.next, [], 10_000, 60_000);
    expect(ok.resolve.map((r) => r.key)).toEqual(["worker.offline.w1"]);
    expect(ok.next).toEqual({});
    expect(diffAlerts(ok.next, [], 20_000, 60_000).resolve).toEqual([]);
  });
});
