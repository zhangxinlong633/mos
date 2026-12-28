import { describe, expect, test } from "bun:test";
import { percentile, runConcurrent, summarizeLatencies } from "./bench.ts";

describe("商用压测分位与并发执行器", () => {
  test("正确计算 P50 / P95 / P99 与错误聚合", () => {
    expect(percentile([], 95)).toBe(0);
    expect(percentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 50)).toBe(50);
    expect(percentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 95)).toBe(100);

    const summary = summarizeLatencies([
      { ok: true, ms: 10 },
      { ok: true, ms: 20 },
      { ok: true, ms: 30 },
      { ok: true, ms: 100 },
      { ok: false, ms: 50, error: "HTTP 503" },
    ], 500);
    expect(summary.total).toBe(5);
    expect(summary.ok).toBe(4);
    expect(summary.failed).toBe(1);
    expect(summary.p50Ms).toBe(20);
    expect(summary.p95Ms).toBe(100);
    expect(summary.rps).toBe(10);
    expect(summary.errors).toEqual({ "HTTP 503": 1 });
  });

  test("并发执行器严格限制同时在飞任务数并保持索引顺序", async () => {
    let inflight = 0;
    let maxInflight = 0;
    const { results } = await runConcurrent(12, 3, async (idx) => {
      inflight += 1;
      if (inflight > maxInflight) maxInflight = inflight;
      await Bun.sleep(5);
      inflight -= 1;
      return idx * 2;
    });
    expect(maxInflight).toBeLessThanOrEqual(3);
    expect(results).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22]);
  });
});
