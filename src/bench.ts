/**
 * 商用压测与延迟分位统计核心（纯函数 + 并发执行器）。
 */

export type LatencySummary = {
  total: number;
  ok: number;
  failed: number;
  durationMs: number;
  rps: number;
  minMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  errors: Record<string, number>;
};

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const clamped = Math.max(0, Math.min(100, p));
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((clamped / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

export function summarizeLatencies(
  samples: { ok: boolean; ms: number; error?: string }[],
  durationMs: number,
): LatencySummary {
  const okSamples = samples.filter((s) => s.ok).map((s) => s.ms).sort((a, b) => a - b);
  const errors: Record<string, number> = {};
  let failed = 0;
  for (const s of samples) {
    if (!s.ok) {
      failed += 1;
      const key = s.error || "unknown";
      errors[key] = (errors[key] ?? 0) + 1;
    }
  }
  const safeDur = Math.max(1, durationMs);
  return {
    total: samples.length,
    ok: okSamples.length,
    failed,
    durationMs: Math.round(durationMs),
    rps: Number(((samples.length * 1000) / safeDur).toFixed(1)),
    minMs: okSamples.length ? Math.round(okSamples[0]!) : 0,
    p50Ms: Math.round(percentile(okSamples, 50)),
    p95Ms: Math.round(percentile(okSamples, 95)),
    p99Ms: Math.round(percentile(okSamples, 99)),
    maxMs: okSamples.length ? Math.round(okSamples[okSamples.length - 1]!) : 0,
    errors,
  };
}

/** 固定并发度执行 total 次任务，返回按完成收集的样本与总耗时。 */
export async function runConcurrent<T>(
  total: number,
  concurrency: number,
  worker: (index: number) => Promise<T>,
): Promise<{ results: T[]; durationMs: number }> {
  const count = Math.max(0, Math.floor(total));
  const limit = Math.max(1, Math.min(count || 1, Math.floor(concurrency)));
  const results = new Array<T>(count);
  let cursor = 0;
  const t0 = performance.now();

  async function loop() {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= count) return;
      results[idx] = await worker(idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => loop()));
  return { results, durationMs: performance.now() - t0 };
}
