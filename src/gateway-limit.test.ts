import { expect, test } from "bun:test";
import { createGatewayLimiter, gatewayCaller } from "./gateway-limit.ts";

function clock(start = 0) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

test("两个调用方各提交 200 项互不影响", () => {
  const c = clock();
  const limit = createGatewayLimiter({ ratePerSec: 100, burst: 500, maxInflight: 2000, now: c.now });
  const a = limit.take("a", 200);
  const b = limit.take("b", 200);
  expect(a.ok).toBe(true);
  expect(b.ok).toBe(true);
});

test("同一调用方用完令牌后要等，等多久按补充速度算", () => {
  const c = clock();
  const limit = createGatewayLimiter({ ratePerSec: 100, burst: 500, maxInflight: 2000, now: c.now });
  expect(limit.take("a", 500).ok).toBe(true);
  const denied = limit.take("a", 200);
  expect(denied.ok).toBe(false);
  if (!denied.ok) expect(denied.retryAfterSec).toBe(2);
  expect(limit.take("b", 200).ok).toBe(true);
  c.advance(2000);
  expect(limit.take("a", 200).ok).toBe(true);
});

test("一批超过突发量时，令牌满了也放行，之后欠的要补回来", () => {
  const c = clock();
  const limit = createGatewayLimiter({ ratePerSec: 100, burst: 300, maxInflight: 2000, now: c.now });
  expect(limit.take("a", 500).ok).toBe(true);
  const denied = limit.take("a", 1);
  expect(denied.ok).toBe(false);
  if (!denied.ok) expect(denied.retryAfterSec).toBe(3);
});

test("在途总量超过后端上限时才因后端忙拒绝，释放后恢复", () => {
  const c = clock();
  const limit = createGatewayLimiter({ ratePerSec: 1000, burst: 1000, maxInflight: 300, now: c.now });
  const a = limit.take("a", 200);
  expect(a.ok).toBe(true);
  const b = limit.take("b", 200);
  expect(b.ok).toBe(false);
  if (!b.ok) expect(b.reason).toContain("后端");
  if (a.ok) a.release();
  const again = limit.take("b", 200);
  expect(again.ok).toBe(true);
  if (again.ok) {
    again.release();
    again.release();
  }
  expect(limit.inflight()).toBe(0);
});

test("在途为空时，单批超过在途上限也放行，避免永远进不来", () => {
  const limit = createGatewayLimiter({ ratePerSec: 1000, burst: 1000, maxInflight: 100 });
  expect(limit.take("a", 500).ok).toBe(true);
});

test("后端忙被拒时不扣调用方令牌", () => {
  const c = clock();
  const limit = createGatewayLimiter({ ratePerSec: 1, burst: 300, maxInflight: 250, now: c.now });
  limit.take("a", 200);
  expect(limit.take("b", 200).ok).toBe(false);
  expect(limit.take("b", 50).ok).toBe(true);
});

test("调用方优先取请求头，其次取对端地址", () => {
  expect(gatewayCaller(new Headers({ "x-mos-caller": " ci-bot " }), "10.0.0.2")).toBe("ci-bot");
  expect(gatewayCaller(new Headers(), "10.0.0.2")).toBe("ip:10.0.0.2");
  expect(gatewayCaller(new Headers({ "x-mos-caller": "x".repeat(100) }), undefined)).toHaveLength(64);
  expect(gatewayCaller(new Headers(), undefined)).toBe("anon");
});
