import { describe, expect, test } from "bun:test";
import { createLoginLimiter } from "./login-limit.ts";

describe("登录防爆破限流", () => {
  test("连续失败达到阈值后锁定并返回 Retry-After，窗口过后自动解锁", () => {
    const limiter = createLoginLimiter({ maxAttempts: 3, windowMs: 60_000, lockMs: 120_000 });
    expect(limiter.check("10.0.0.1", "admin", 0)).toEqual({ ok: true });
    expect(limiter.fail("10.0.0.1", "admin", 1000).locked).toBe(false);
    expect(limiter.fail("10.0.0.1", "admin", 2000).locked).toBe(false);
    const third = limiter.fail("10.0.0.1", "admin", 3000);
    expect(third.locked).toBe(true);
    expect(third.retryAfterSec).toBe(120);

    // 同一用户名换 IP 仍被锁定
    const byUser = limiter.check("10.0.0.2", "admin", 10_000);
    expect(byUser.ok).toBe(false);
    if (!byUser.ok) expect(byUser.retryAfterSec).toBe(113);

    // 同一 IP 换用户名仍被锁定
    const byIp = limiter.check("10.0.0.1", "other", 10_000);
    expect(byIp.ok).toBe(false);

    // 锁定时长过后恢复
    expect(limiter.check("10.0.0.1", "admin", 124_000)).toEqual({ ok: true });
  });

  test("登录成功后清空计数，不再累计旧失败", () => {
    const limiter = createLoginLimiter({ maxAttempts: 3, windowMs: 60_000, lockMs: 60_000 });
    limiter.fail("10.0.0.1", "alice", 1000);
    limiter.fail("10.0.0.1", "alice", 2000);
    limiter.reset("10.0.0.1", "alice");
    const next = limiter.fail("10.0.0.1", "alice", 3000);
    expect(next.locked).toBe(false);
    expect(next.attempts).toBe(1);
  });
});
