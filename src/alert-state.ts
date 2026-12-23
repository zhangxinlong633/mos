/**
 * 值班告警的判定与去重（2.2）。
 * - `evaluateAlerts` 把一次巡检的观测变成一组带稳定键的告警。
 * - `diffAlerts` 和上一次的状态比：新出现的发出“告警”，消失的发出“恢复”，
 *   持续存在的只在超过提醒间隔后再提醒一次，不每分钟轰炸。
 */

import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";

/** 证书还剩几天（向下取整）。没配或读不到时返回 undefined。 */
export function certDaysLeft(certPath: string | undefined, now = Date.now()): number | undefined {
  if (!certPath) return undefined;
  try {
    const cert = new X509Certificate(readFileSync(certPath));
    return Math.floor((Date.parse(cert.validTo) - now) / 86_400_000);
  } catch {
    return undefined;
  }
}

export type Alert = { key: string; severity: "critical" | "warning"; text: string };

export type AlertObservation = {
  recordOk: boolean;
  storageOk: boolean;
  storageLost: number;
  stardustOk: boolean;
  offlineWorkers: string[];
  skewedWorkers: { id: string; skewMs: number }[];
  unverifiedWorkers: { id: string; reason: string }[];
  queued?: number;
  queueLimit?: number;
  tlsDaysLeft?: number;
};

export function evaluateAlerts(o: AlertObservation): Alert[] {
  const out: Alert[] = [];
  if (!o.recordOk) out.push({ key: "record.down", severity: "critical", text: "分布式 KVDB 不可达" });
  if (!o.storageOk) out.push({ key: "storage.down", severity: "critical", text: "分布式 FS 未就绪" });
  if (o.storageLost > 0) out.push({ key: "storage.lost", severity: "critical", text: `分布式 FS 有 ${o.storageLost} 个丢失对象` });
  if (!o.stardustOk) out.push({ key: "stardust.down", severity: "critical", text: "分布式任务 API 不可达" });
  for (const id of o.offlineWorkers) out.push({ key: `worker.offline.${id}`, severity: "critical", text: `工人 ${id} 掉线` });
  for (const w of o.skewedWorkers) {
    out.push({ key: `worker.skew.${w.id}`, severity: "warning", text: `工人 ${w.id} 时钟偏差 ${Math.round(w.skewMs)} ms` });
  }
  for (const w of o.unverifiedWorkers) {
    out.push({ key: `worker.auth.${w.id}`, severity: "warning", text: `工人 ${w.id} 未通过节点认证：${w.reason}` });
  }
  if (o.queueLimit && (o.queued ?? 0) > o.queueLimit) {
    out.push({ key: "queue.backlog", severity: "warning", text: `排队 ${o.queued} 件，超过阈值 ${o.queueLimit}` });
  }
  if (o.tlsDaysLeft !== undefined && o.tlsDaysLeft <= 10) {
    out.push({
      key: "tls.expiry",
      severity: o.tlsDaysLeft <= 3 ? "critical" : "warning",
      text: `本机 TLS 证书还剩 ${o.tlsDaysLeft} 天，执行 mos-member renew 并重启`,
    });
  }
  return out;
}

export type AlertState = Record<string, { since: number; lastSent: number; text: string }>;

export type AlertDiff = {
  fire: Alert[];
  remind: Alert[];
  resolve: { key: string; text: string; since: number }[];
  next: AlertState;
};

export function diffAlerts(prev: AlertState, current: Alert[], now: number, repeatMs: number): AlertDiff {
  const next: AlertState = {};
  const fire: Alert[] = [];
  const remind: Alert[] = [];
  for (const alert of current) {
    const old = prev[alert.key];
    if (!old) {
      fire.push(alert);
      next[alert.key] = { since: now, lastSent: now, text: alert.text };
    } else if (repeatMs > 0 && now - old.lastSent >= repeatMs) {
      remind.push(alert);
      next[alert.key] = { since: old.since, lastSent: now, text: alert.text };
    } else {
      next[alert.key] = { ...old, text: alert.text };
    }
  }
  const resolve = Object.entries(prev)
    .filter(([key]) => !next[key])
    .map(([key, row]) => ({ key, text: row.text, since: row.since }));
  return { fire, remind, resolve, next };
}
