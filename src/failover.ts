/**
 * 多端点自动故障转移与轻量熔断器：
 * 支持 RECORD_URLS / S3DFS_API_URLS / STARDUST_API_URLS（逗号分隔）。
 * 主端点不可达、超时或返回 502/503/504 时，毫秒级切到下一个健康端点，
 * 并对故障端点施加短冷却（默认 15s），避免每次请求重复卡死在坏节点。
 */
import { mosFetch, mosScheme } from "./tls-fetch.ts";

export type ServiceKind = "record" | "s3dfs" | "stardust";
type Env = Record<string, string | undefined>;

const COOLDOWN_MS = 15_000;
const breaker = new Map<string, { downUntil: number; fails: number }>();

export function resetFailoverState(): void {
  breaker.clear();
}

export function primaryOrigin(env: Env, kind: ServiceKind): string {
  if (kind === "record") {
    if (env.RECORD_URL) return env.RECORD_URL.replace(/\/+$/, "");
    const host = env.RECORD_HOST ?? "127.0.0.1";
    const port = env.RECORD_PORT ?? "9820";
    const scheme = env.RECORD_SCHEME ?? mosScheme(env);
    return `${scheme}://${host}:${port}`;
  }
  if (kind === "s3dfs") {
    if (env.S3DFS_API_URL) return env.S3DFS_API_URL.replace(/\/+$/, "");
    const host = env.S3DFS_API_HOST ?? "127.0.0.1";
    const port = env.S3DFS_API_PORT ?? "9000";
    const scheme = env.S3DFS_API_SCHEME ?? mosScheme(env);
    return `${scheme}://${host}:${port}`;
  }
  if (env.STARDUST_API_URL) return env.STARDUST_API_URL.replace(/\/+$/, "");
  const host = env.STARDUST_API_HOST ?? "127.0.0.1";
  const port = env.STARDUST_API_PORT ?? "9740";
  const scheme = env.STARDUST_API_SCHEME ?? mosScheme(env);
  return `${scheme}://${host}:${port}`;
}

export function serviceOrigins(env: Env, kind: ServiceKind): string[] {
  const pluralKey = kind === "record"
    ? "RECORD_URLS"
    : kind === "s3dfs"
      ? "S3DFS_API_URLS"
      : "STARDUST_API_URLS";
  const raw = env[pluralKey]?.trim() ?? "";
  const list: string[] = [];
  const seen = new Set<string>();
  const add = (u: string) => {
    const clean = u.trim().replace(/\/+$/, "");
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    list.push(clean);
  };
  if (raw) {
    for (const part of raw.split(",")) add(part);
  }
  add(primaryOrigin(env, kind));
  return list;
}

function orderByHealth(origins: string[], now: number): string[] {
  if (origins.length <= 1) return origins;
  const healthy: string[] = [];
  const cooling: string[] = [];
  for (const o of origins) {
    const st = breaker.get(o);
    if (st && st.downUntil > now) cooling.push(o);
    else healthy.push(o);
  }
  return [...healthy, ...cooling];
}

function isRetryableStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

export async function fetchService(
  env: Env,
  kind: ServiceKind,
  buildRequest: (origin: string) => { url: string | URL; init?: RequestInit },
  opts?: {
    fetcher?: (env: Env, url: string | URL, init?: RequestInit) => Promise<Response>;
    now?: () => number;
    cooldownMs?: number;
  },
): Promise<Response> {
  const origins = serviceOrigins(env, kind);
  const nowFn = opts?.now ?? Date.now;
  const cooldownMs = opts?.cooldownMs ?? COOLDOWN_MS;
  const fetcher = opts?.fetcher ?? mosFetch;
  const ordered = orderByHealth(origins, nowFn());

  let lastError: unknown = null;
  let lastRes: Response | null = null;

  for (let i = 0; i < ordered.length; i += 1) {
    const origin = ordered[i]!;
    const { url, init } = buildRequest(origin);
    try {
      const res = await fetcher(env, url, init);
      if (isRetryableStatus(res.status) && i < ordered.length - 1) {
        const prev = breaker.get(origin);
        breaker.set(origin, { downUntil: nowFn() + cooldownMs, fails: (prev?.fails ?? 0) + 1 });
        lastRes = res;
        continue;
      }
      breaker.delete(origin);
      return res;
    } catch (err) {
      lastError = err;
      if (origins.length > 1) {
        const prev = breaker.get(origin);
        breaker.set(origin, { downUntil: nowFn() + cooldownMs, fails: (prev?.fails ?? 0) + 1 });
      }
    }
  }
  if (lastRes) return lastRes;
  throw lastError instanceof Error ? lastError : new Error(String(lastError || "服务不可达"));
}
