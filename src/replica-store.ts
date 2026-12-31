/**
 * 通用多副本常驻服务清单持久化存储（复用混合 KV：优先 dleveldb，离线自动降级本机 JSON）。
 */
import type { ModelKvAdapter } from "./model-store.ts";
import { cleanRuntimeServiceName, normalizeRoutePrefix, type ReplicaServiceSpec } from "./replica-runtime.ts";

const RUNTIME_SPEC_PREFIX = "runtime/service/";

export async function listRuntimeSpecs(kv: ModelKvAdapter): Promise<ReplicaServiceSpec[]> {
  const keys = await kv.scan(RUNTIME_SPEC_PREFIX);
  const rows = await Promise.all(keys.map((k) => kv.get(k)));
  const out: ReplicaServiceSpec[] = [];
  for (const raw of rows) {
    if (!raw) continue;
    try {
      out.push(JSON.parse(raw) as ReplicaServiceSpec);
    } catch {
      // skip corrupt record
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function saveRuntimeSpec(kv: ModelKvAdapter, spec: ReplicaServiceSpec): Promise<ReplicaServiceSpec> {
  const name = cleanRuntimeServiceName(spec.name);
  const clean: ReplicaServiceSpec = {
    ...spec,
    name,
    routePrefix: normalizeRoutePrefix(name, spec.routePrefix),
    replicas: Math.max(0, Math.min(32, Math.round(Number(spec.replicas) || 0))),
    stripPrefix: spec.stripPrefix !== false,
    publicApi: spec.publicApi !== false,
    enabled: spec.enabled !== false,
  };
  await kv.put(`${RUNTIME_SPEC_PREFIX}${encodeURIComponent(name)}`, JSON.stringify(clean));
  return clean;
}

export async function deleteRuntimeSpec(kv: ModelKvAdapter, name: string): Promise<void> {
  await kv.del(`${RUNTIME_SPEC_PREFIX}${encodeURIComponent(cleanRuntimeServiceName(name))}`);
}
