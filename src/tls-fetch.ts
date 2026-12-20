/**
 * Mos 访问记录、文件和任务服务时的 TLS：MOS_TLS=1 时 loadSystemEnv 填上本机证书路径
 * （MOS_TLS_CERT / MOS_TLS_KEY / MOS_TLS_CA），https 地址带上本机证书。
 */
import { existsSync, readFileSync } from "node:fs";

type Env = Record<string, string | undefined>;
export type TlsMaterial = { cert: string; key: string; ca: string };

let cached: { key: string; tls: TlsMaterial | undefined } | undefined;

export function mosTls(env: Env): TlsMaterial | undefined {
  if (env.MOS_TLS?.trim() !== "1") return undefined;
  const paths = { cert: env.MOS_TLS_CERT ?? "", key: env.MOS_TLS_KEY ?? "", ca: env.MOS_TLS_CA ?? "" };
  const cacheKey = `${paths.cert}|${paths.key}|${paths.ca}`;
  if (cached?.key === cacheKey) return cached.tls;
  for (const file of Object.values(paths)) {
    if (!file || !existsSync(file)) throw new Error(`开了 MOS_TLS 但本机还没有证书（${file || "MOS_TLS_CERT"}）：先 up 领证。`);
  }
  const tls = { cert: readFileSync(paths.cert, "utf8"), key: readFileSync(paths.key, "utf8"), ca: readFileSync(paths.ca, "utf8") };
  cached = { key: cacheKey, tls };
  return tls;
}

export function mosScheme(env: Env): "http" | "https" {
  return env.MOS_TLS?.trim() === "1" ? "https" : "http";
}

export function mosFetch(env: Env, url: string | URL, init?: RequestInit): Promise<Response> {
  if (!String(url).startsWith("https:")) return fetch(url, init);
  const tls = mosTls(env);
  return fetch(url, tls ? ({ ...init, tls } as RequestInit) : init);
}
