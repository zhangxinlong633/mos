/**
 * 模型部署清单与对外 API Key（mos_sk_...）持久化存储：
 * - 优先写入 Mos 分布式 KVDB（dleveldb 系统命名空间）；
 * - 若单机开发/演示模式未拉起 dleveldb，自动优雅降级至本机 var/models-fallback.json；
 * - API Key 仅存 SHA-256 哈希与前缀，明文只在签发时返回一次，支持模型白名单、RPM 限流与立即吊销。
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, rename } from "node:fs/promises";
import path from "node:path";
import { deleteRecord, getRecord, putRecord, scanRecordKeys } from "./client.ts";
import type { MosEnv } from "./env.ts";
import { systemNamespace } from "./namespace.ts";
import { cleanModelName, type ModelDeploymentSpec } from "./model-serving.ts";

export type ModelApiKeyRecord = {
  id: string;
  name: string;
  prefix: string;
  hashHex: string;
  namespace: string;
  /** 允许调用的模型列表，["*"] 表示全部公开模型 */
  models: string[];
  rpmLimit: number;
  createdBy: string;
  createdAt: string;
  expiresAt?: string | null;
};

export type PublicModelApiKey = Omit<ModelApiKeyRecord, "hashHex">;

export type ModelKvAdapter = {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  del(key: string): Promise<void>;
  scan(prefix: string): Promise<string[]>;
};

const MODEL_SPEC_PREFIX = "model/spec/";
const API_KEY_PREFIX = "model/apikey/";

function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

function safeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

/** 带本机 JSON 降级的持久化 KV 适配器（集群有 dleveldb 时优先走 dleveldb，离线单机也能照常部署模型）。 */
export function createHybridModelKv(env: MosEnv, namespace: string, fallbackFile: string): ModelKvAdapter {
  const sysNs = systemNamespace(namespace);

  async function readFallback(): Promise<Record<string, string>> {
    try {
      const f = Bun.file(fallbackFile);
      if (!(await f.exists())) return {};
      const parsed = JSON.parse(await f.text()) as Record<string, string>;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  async function writeFallback(map: Record<string, string>): Promise<void> {
    await mkdir(path.dirname(fallbackFile), { recursive: true });
    const tmp = `${fallbackFile}.tmp.${process.pid}`;
    await Bun.write(tmp, JSON.stringify(map, null, 2));
    await rename(tmp, fallbackFile);
  }

  return {
    async get(key) {
      try {
        const val = await getRecord(env, sysNs, key);
        if (val !== null) return val;
      } catch {
        // fallback below
      }
      const fb = await readFallback();
      return fb[key] ?? null;
    },
    async put(key, value) {
      const fb = await readFallback();
      fb[key] = value;
      await writeFallback(fb);
      try {
        await putRecord(env, sysNs, key, value);
      } catch {
        // standalone fallback already persisted
      }
    },
    async del(key) {
      const fb = await readFallback();
      delete fb[key];
      await writeFallback(fb);
      try {
        await deleteRecord(env, sysNs, key);
      } catch {
        // standalone fallback already deleted
      }
    },
    async scan(prefix) {
      const merged = new Set<string>();
      try {
        for (const k of await scanRecordKeys(env, sysNs, prefix)) merged.add(k);
      } catch {
        // fallback below
      }
      const fb = await readFallback();
      for (const k of Object.keys(fb)) {
        if (k.startsWith(prefix)) merged.add(k);
      }
      return [...merged].sort();
    },
  };
}

export async function listModelSpecs(kv: ModelKvAdapter): Promise<ModelDeploymentSpec[]> {
  const keys = await kv.scan(MODEL_SPEC_PREFIX);
  const rows = await Promise.all(keys.map((k) => kv.get(k)));
  const out: ModelDeploymentSpec[] = [];
  for (const raw of rows) {
    if (!raw) continue;
    try {
      out.push(JSON.parse(raw) as ModelDeploymentSpec);
    } catch {
      // ignore bad row
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function saveModelSpec(kv: ModelKvAdapter, spec: ModelDeploymentSpec): Promise<ModelDeploymentSpec> {
  const clean: ModelDeploymentSpec = {
    ...spec,
    name: cleanModelName(spec.name),
    replicas: Math.max(0, Math.min(8, Math.round(Number(spec.replicas) || 1))),
    publicApi: spec.publicApi !== false,
    enabled: spec.enabled !== false,
  };
  await kv.put(`${MODEL_SPEC_PREFIX}${encodeURIComponent(clean.name)}`, JSON.stringify(clean));
  return clean;
}

export async function deleteModelSpec(kv: ModelKvAdapter, name: string): Promise<void> {
  await kv.del(`${MODEL_SPEC_PREFIX}${encodeURIComponent(cleanModelName(name))}`);
}

export async function createModelApiKey(
  kv: ModelKvAdapter,
  input: {
    name: string;
    namespace: string;
    models?: string[];
    rpmLimit?: number;
    createdBy: string;
    expiresInDays?: number;
  },
): Promise<{ secret: string; key: PublicModelApiKey }> {
  const cleanName = input.name.trim().slice(0, 64);
  if (!cleanName) throw new Error("API Key 名称不能为空");
  const id = `key_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
  const secret = `mos_sk_${randomBytes(24).toString("hex")}`;
  const prefix = `${secret.slice(0, 14)}...`;
  const models = input.models?.length
    ? [...new Set(input.models.map((m) => m.trim()).filter(Boolean))]
    : ["*"];
  const rpmLimit = Math.max(1, Math.min(6000, Math.round(Number(input.rpmLimit) || 60)));
  const now = new Date();
  const expiresAt = input.expiresInDays && input.expiresInDays > 0
    ? new Date(now.getTime() + input.expiresInDays * 86_400_000).toISOString()
    : null;

  const record: ModelApiKeyRecord = {
    id,
    name: cleanName,
    prefix,
    hashHex: hashSecret(secret),
    namespace: input.namespace,
    models,
    rpmLimit,
    createdBy: input.createdBy,
    createdAt: now.toISOString(),
    expiresAt,
  };
  await kv.put(`${API_KEY_PREFIX}${id}`, JSON.stringify(record));
  const { hashHex: _hidden, ...pub } = record;
  return { secret, key: pub };
}

export async function listModelApiKeys(kv: ModelKvAdapter): Promise<PublicModelApiKey[]> {
  const keys = await kv.scan(API_KEY_PREFIX);
  const rows = await Promise.all(keys.map((k) => kv.get(k)));
  const out: PublicModelApiKey[] = [];
  for (const raw of rows) {
    if (!raw) continue;
    try {
      const { hashHex: _hidden, ...pub } = JSON.parse(raw) as ModelApiKeyRecord;
      out.push(pub);
    } catch {
      // skip
    }
  }
  return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export async function revokeModelApiKey(kv: ModelKvAdapter, id: string): Promise<void> {
  const clean = id.trim();
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(clean)) throw new Error("API Key ID 不合法");
  await kv.del(`${API_KEY_PREFIX}${clean}`);
}

/** 外部模型 API 密钥校验与单密钥 RPM 滑动窗口限流器。 */
export function createModelApiKeyAuthorizer(kv: ModelKvAdapter) {
  const windows = new Map<string, number[]>();

  return {
    async verify(
      rawBearer: string | null | undefined,
      requestedModel?: string,
    ): Promise<
      | { ok: true; key: PublicModelApiKey }
      | { ok: false; status: 401 | 403 | 429; error: string; retryAfterSec?: number }
    > {
      const token = (rawBearer ?? "").replace(/^Bearer\s+/i, "").trim();
      if (!token.startsWith("mos_sk_")) {
        return { ok: false, status: 401, error: "缺少或无效的模型 API Key（需要 Authorization: Bearer mos_sk_...）" };
      }
      const targetHash = hashSecret(token);
      const keys = await kv.scan(API_KEY_PREFIX);
      const rows = await Promise.all(keys.map((k) => kv.get(k)));
      let matched: ModelApiKeyRecord | null = null;
      for (const raw of rows) {
        if (!raw) continue;
        try {
          const rec = JSON.parse(raw) as ModelApiKeyRecord;
          if (rec.hashHex && safeHexEqual(rec.hashHex, targetHash)) {
            matched = rec;
            break;
          }
        } catch {
          // ignore
        }
      }
      if (!matched) {
        return { ok: false, status: 401, error: "无效或已吊销的模型 API Key" };
      }
      if (matched.expiresAt && Date.parse(matched.expiresAt) <= Date.now()) {
        return { ok: false, status: 401, error: "模型 API Key 已过期" };
      }
      if (requestedModel && !matched.models.includes("*") && !matched.models.includes(requestedModel)) {
        return { ok: false, status: 403, error: `此 API Key 无权访问模型 ${requestedModel}` };
      }

      // 每分钟滑动窗口限流
      const now = Date.now();
      const cutoff = now - 60_000;
      const hits = (windows.get(matched.id) ?? []).filter((ts) => ts > cutoff);
      if (hits.length >= matched.rpmLimit) {
        const retryAfterSec = Math.max(1, Math.ceil((hits[0]! + 60_000 - now) / 1000));
        return { ok: false, status: 429, error: `超过该 API Key 限流上限（${matched.rpmLimit} 次/分钟）`, retryAfterSec };
      }
      hits.push(now);
      windows.set(matched.id, hits);

      const { hashHex: _hidden, ...pub } = matched;
      return { ok: true, key: pub };
    },
  };
}
