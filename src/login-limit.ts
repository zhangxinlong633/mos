/**
 * 登录防爆破限流器：按来源 IP 与用户名双维度滑动窗口计数。
 * 连续失败超过阈值后临时锁定并返回 Retry-After 秒数；登录成功后立即清零对应计数。
 */

export type LoginLimitOptions = {
  /** 窗口内允许的最大连续失败次数，默认 5。 */
  maxAttempts?: number;
  /** 统计失败次数的滑动窗口（毫秒），默认 5 分钟。 */
  windowMs?: number;
  /** 触发后的锁定时长（毫秒），默认 10 分钟。 */
  lockMs?: number;
  /** 内存键上限，防止随机用户名/IP 枚举撑爆内存。 */
  maxKeys?: number;
};

export type LoginCheckResult =
  | { ok: true }
  | { ok: false; retryAfterSec: number; reason: string };

export type LoginFailResult = {
  locked: boolean;
  retryAfterSec: number;
  attempts: number;
};

type Bucket = {
  fails: number[];
  lockedUntil: number;
  touchedAt: number;
};

export function createLoginLimiter(opts: LoginLimitOptions = {}) {
  const maxAttempts = Math.max(1, opts.maxAttempts ?? 5);
  const windowMs = Math.max(1000, opts.windowMs ?? 5 * 60_000);
  const lockMs = Math.max(1000, opts.lockMs ?? 10 * 60_000);
  const maxKeys = Math.max(64, opts.maxKeys ?? 4096);
  const buckets = new Map<string, Bucket>();

  function keysFor(ip: string, name?: string): string[] {
    const out: string[] = [];
    const cleanIp = (ip || "unknown").trim().toLowerCase().slice(0, 128);
    out.push(`ip:${cleanIp}`);
    const cleanName = (name ?? "").trim().toLowerCase().slice(0, 64);
    if (cleanName) out.push(`user:${cleanName}`);
    return out;
  }

  function prune(now: number) {
    if (buckets.size <= maxKeys) return;
    for (const [k, b] of buckets) {
      if (b.lockedUntil <= now && b.fails.every((t) => now - t >= windowMs)) {
        buckets.delete(k);
      }
    }
    if (buckets.size <= maxKeys) return;
    // 仍超限时按最久未触碰淘汰
    const ordered = [...buckets.entries()].sort((a, b) => a[1].touchedAt - b[1].touchedAt);
    const drop = buckets.size - maxKeys;
    for (let i = 0; i < drop; i += 1) {
      buckets.delete(ordered[i]![0]);
    }
  }

  function activeLockSec(key: string, now: number): number {
    const b = buckets.get(key);
    if (!b) return 0;
    if (b.lockedUntil > now) return Math.max(1, Math.ceil((b.lockedUntil - now) / 1000));
    return 0;
  }

  function check(ip: string, name?: string, now = Date.now()): LoginCheckResult {
    let maxSec = 0;
    for (const key of keysFor(ip, name)) {
      const sec = activeLockSec(key, now);
      if (sec > maxSec) maxSec = sec;
    }
    if (maxSec > 0) {
      return { ok: false, retryAfterSec: maxSec, reason: `登录失败次数过多，请 ${maxSec} 秒后再试` };
    }
    return { ok: true };
  }

  function fail(ip: string, name?: string, now = Date.now()): LoginFailResult {
    prune(now);
    let maxCount = 0;
    let maxRetry = 0;
    let locked = false;
    for (const key of keysFor(ip, name)) {
      let b = buckets.get(key);
      if (!b) {
        b = { fails: [], lockedUntil: 0, touchedAt: now };
        buckets.set(key, b);
      }
      b.touchedAt = now;
      b.fails = b.fails.filter((t) => now - t < windowMs);
      b.fails.push(now);
      if (b.fails.length > maxCount) maxCount = b.fails.length;
      if (b.fails.length >= maxAttempts) {
        b.lockedUntil = Math.max(b.lockedUntil, now + lockMs);
        locked = true;
        const sec = Math.max(1, Math.ceil((b.lockedUntil - now) / 1000));
        if (sec > maxRetry) maxRetry = sec;
      }
    }
    return { locked, retryAfterSec: maxRetry, attempts: maxCount };
  }

  function reset(ip: string, name?: string): void {
    for (const key of keysFor(ip, name)) {
      buckets.delete(key);
    }
  }

  return { check, fail, reset };
}
