// 网关提交限流：每个调用方一个令牌桶，再加一个全网关的在途上限保护后端。

export type LimitDecision =
  | { ok: true; release: () => void }
  | { ok: false; retryAfterSec: number; reason: string };

export type GatewayLimiter = {
  /** cost 是这次要提交的任务件数。放行后提交结束要调用 release。 */
  take(caller: string, cost: number): LimitDecision;
  inflight(): number;
};

type Bucket = { tokens: number; at: number };

const MAX_BUCKETS = 10_000;

export function createGatewayLimiter(opts: {
  ratePerSec: number;
  burst: number;
  maxInflight: number;
  now?: () => number;
}): GatewayLimiter {
  const now = opts.now ?? Date.now;
  const buckets = new Map<string, Bucket>();
  let inflight = 0;

  function refill(caller: string, t: number): Bucket {
    const bucket = buckets.get(caller) ?? { tokens: opts.burst, at: t };
    bucket.tokens = Math.min(opts.burst, bucket.tokens + ((t - bucket.at) / 1000) * opts.ratePerSec);
    bucket.at = t;
    buckets.set(caller, bucket);
    return bucket;
  }

  function prune(t: number): void {
    if (buckets.size <= MAX_BUCKETS) return;
    for (const [caller, bucket] of buckets) {
      if (bucket.tokens + ((t - bucket.at) / 1000) * opts.ratePerSec >= opts.burst) buckets.delete(caller);
    }
  }

  return {
    take(caller, cost) {
      const t = now();
      if (inflight > 0 && inflight + cost > opts.maxInflight) {
        return { ok: false, retryAfterSec: 1, reason: `后端忙：本网关已有 ${inflight} 件任务在提交，请用相同幂等键稍后重试。` };
      }
      const bucket = refill(caller, t);
      // 一批超过突发量时，桶满即可放行，欠下的令牌靠之后补回来。
      const need = Math.min(cost, opts.burst);
      if (bucket.tokens < need) {
        return {
          ok: false,
          retryAfterSec: Math.max(1, Math.ceil((need - bucket.tokens) / opts.ratePerSec)),
          reason: `调用方 ${caller} 提交太快，请用相同幂等键稍后重试。`,
        };
      }
      bucket.tokens -= cost;
      inflight += cost;
      prune(t);
      let released = false;
      return {
        ok: true,
        release() {
          if (released) return;
          released = true;
          inflight -= cost;
        },
      };
    },
    inflight: () => inflight,
  };
}

/** 调用方标识：请求头 x-mos-caller 优先，其次对端地址。 */
export function gatewayCaller(headers: Headers, address: string | undefined): string {
  const named = headers.get("x-mos-caller")?.trim();
  if (named) return named.slice(0, 64);
  return address ? `ip:${address}` : "anon";
}
