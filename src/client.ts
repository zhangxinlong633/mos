// Mos 调用分布式 KVDB、分布式 S3DFS、分布式任务处理。每次都带上命名空间，支持多端点自动故障转移。
import { fetchService, primaryOrigin, serviceOrigins } from "./failover.ts";
import { loadSystemEnv, mosNamespace } from "./namespace.ts";
import { isS3dfsHealthy } from "./ready.ts";
import { s3Credentials, signS3Request } from "./s3-sign.ts";
import type { WorkerHeartbeat } from "./task-placement.ts";
import { objectUrl } from "./work-files.ts";

export type SystemEnv = Record<string, string>;
export { serviceOrigins };

export async function openClient(root: string): Promise<{ env: SystemEnv; namespace: string }> {
  const env = await loadSystemEnv(root);
  return { env, namespace: mosNamespace(env) };
}

function auth(env: SystemEnv): Record<string, string> {
  return { authorization: `Bearer ${env.STARDUST_TOKEN ?? ""}` };
}

export function serviceOrigin(env: SystemEnv, kind: "record" | "s3dfs" | "stardust"): string {
  return primaryOrigin(env, kind);
}

export async function putRecord(env: SystemEnv, namespace: string, key: string, body: Uint8Array | string): Promise<void> {
  const res = await fetchService(env, "record", (origin) => ({
    url: `${origin}/_dleveldb/kv/put`,
    init: {
      method: "POST",
      headers: {
        "x-dleveldb-namespace": namespace,
        "x-dleveldb-key": encodeURIComponent(key),
        "content-type": "application/octet-stream",
      },
      body: typeof body === "string" ? body : body,
    },
  }));
  if (!res.ok) throw new Error(`记录没有写进 ${namespace}：${res.status}`);
}

export async function getRecord(env: SystemEnv, namespace: string, key: string): Promise<string | null> {
  const res = await fetchService(env, "record", (origin) => ({
    url: `${origin}/_dleveldb/kv/get?key=${encodeURIComponent(key)}`,
    init: { headers: { "x-dleveldb-namespace": namespace } },
  }));
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`记录没有读到 ${namespace}/${key}：${res.status}`);
  return await res.text();
}

export type VersionedRecord = { body: string; version: string };

/** 读记录并带上版本号，给 putRecordIf 用。 */
export async function getRecordVersioned(env: SystemEnv, namespace: string, key: string): Promise<VersionedRecord | null> {
  const res = await fetchService(env, "record", (origin) => ({
    url: `${origin}/_dleveldb/kv/get?key=${encodeURIComponent(key)}`,
    init: { headers: { "x-dleveldb-namespace": namespace } },
  }));
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`记录没有读到 ${namespace}/${key}：${res.status}`);
  const version = res.headers.get("x-dleveldb-version");
  if (!version) throw new Error(`记录服务没有返回版本号（${namespace}/${key}），dleveldb 需要支持 put-if。`);
  return { body: await res.text(), version };
}

/**
 * 条件写入：expect 为 null 时要求键不存在，否则要求版本号相同。
 * 条件不满足返回 false；主副本不可达等错误照常抛出。
 */
export async function putRecordIf(
  env: SystemEnv,
  namespace: string,
  key: string,
  body: string,
  expect: string | null,
): Promise<boolean> {
  const res = await fetchService(env, "record", (origin) => ({
    url: `${origin}/_dleveldb/kv/put-if`,
    init: {
      method: "POST",
      headers: {
        "x-dleveldb-namespace": namespace,
        "x-dleveldb-key": encodeURIComponent(key),
        "content-type": "application/octet-stream",
        ...(expect === null ? { "x-dleveldb-if-none-match": "*" } : { "x-dleveldb-if-match": expect }),
      },
      body,
    },
  }));
  if (res.status === 412) return false;
  if (!res.ok) throw new Error(`记录没有条件写进 ${namespace}/${key}：${res.status} ${await res.text()}`);
  return true;
}

export async function deleteRecord(env: SystemEnv, namespace: string, key: string): Promise<boolean> {
  const res = await fetchService(env, "record", (origin) => ({
    url: `${origin}/_dleveldb/kv/delete`,
    init: {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-dleveldb-namespace": namespace,
      },
      body: JSON.stringify({ key }),
    },
  }));
  if (!res.ok) throw new Error(`记录没有删掉 ${namespace}/${key}：${res.status}`);
  const body = await res.json() as { deleted?: boolean };
  return Boolean(body.deleted);
}

/** 前缀扫键（不含值），再按需 get。 */
export async function scanRecordKeys(
  env: SystemEnv,
  namespace: string,
  prefix: string,
  maxKeys = 40,
): Promise<string[]> {
  const res = await fetchService(env, "record", (origin) => ({
    url: `${origin}/_dleveldb/kv/scan`,
    init: {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-dleveldb-namespace": namespace,
      },
      body: JSON.stringify({ prefix, maxKeys }),
    },
  }));
  const text = await res.text();
  if (!res.ok) throw new Error(text || `记录没有扫到 ${namespace}/${prefix}`);
  const body = JSON.parse(text) as { objects?: { key?: string }[] };
  return (body.objects ?? []).map((item) => item.key).filter((key): key is string => Boolean(key));
}

export async function locateFile(
  env: SystemEnv,
  bucket: string,
  key: string,
  namespace = "",
): Promise<{ nodeId: string; address: string }[]> {
  const res = await fetchService(env, "s3dfs", (origin) => {
    const url = new URL(`${origin}/_s3dfs/locate`);
    url.searchParams.set("bucket", bucket);
    url.searchParams.set("key", key);
    return {
      url,
      init: {
        signal: AbortSignal.timeout(2000),
        headers: namespace ? { "x-s3dfs-namespace": namespace } : {},
      },
    };
  });
  if (!res.ok) return [];
  const body = await res.json() as { replicas?: { nodeId: string; address: string }[] };
  return Array.isArray(body.replicas) ? body.replicas : [];
}

export async function s3dfsHealth(env: SystemEnv): Promise<{ ok: boolean; body: unknown }> {
  try {
    const res = await fetchService(env, "s3dfs", (origin) => ({
      url: `${origin}/_s3dfs/health`,
      init: { signal: AbortSignal.timeout(2000) },
    }));
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    return { ok: res.ok && isS3dfsHealthy(body), body };
  } catch {
    return { ok: false, body: null };
  }
}

function s3Headers(namespace: string): Record<string, string> {
  return namespace ? { "x-s3dfs-namespace": namespace } : {};
}

function s3SignedHeaders(
  env: SystemEnv,
  method: string,
  url: URL,
  namespace: string,
  body?: Uint8Array | string,
): Record<string, string> {
  const headers = s3Headers(namespace);
  const credentials = s3Credentials(env);
  if (!credentials) return headers;
  return { ...headers, ...signS3Request({ method, url, body, credentials }) };
}

export type StoredFileEntry = {
  bucket: string;
  key: string;
  bytes: number;
  lastModified: string;
};

/** 解析 S3 ListObjectsV2 XML 返回的 `<Contents>` 条目。 */
export function parseS3ListXml(xml: string, bucket: string): StoredFileEntry[] {
  const out: StoredFileEntry[] = [];
  const decodeXml = (s: string) => s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'");
  const blocks = xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g);
  for (const m of blocks) {
    const block = m[1] ?? "";
    const key = /<Key>([\s\S]*?)<\/Key>/.exec(block)?.[1];
    if (!key) continue;
    const size = Number(/<Size>(\d+)<\/Size>/.exec(block)?.[1] ?? "0");
    const lastModified = /<LastModified>([\s\S]*?)<\/LastModified>/.exec(block)?.[1] ?? "";
    out.push({
      bucket,
      key: decodeXml(key),
      bytes: Number.isFinite(size) ? size : 0,
      lastModified: decodeXml(lastModified),
    });
  }
  return out;
}

export async function listFiles(
  env: SystemEnv,
  namespace: string,
  bucket = "files",
  prefix = "",
  maxKeys = 100,
): Promise<StoredFileEntry[]> {
  const res = await fetchService(env, "s3dfs", (origin) => {
    const url = new URL(`${origin}/${encodeURIComponent(bucket)}`);
    url.searchParams.set("list-type", "2");
    url.searchParams.set("max-keys", String(Math.max(1, Math.min(500, maxKeys))));
    if (prefix) url.searchParams.set("prefix", prefix);
    return {
      url,
      init: {
        headers: s3SignedHeaders(env, "GET", url, namespace),
        signal: AbortSignal.timeout(5000),
      },
    };
  });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`列出文件失败 ${bucket}：${res.status}`);
  const xml = await res.text();
  return parseS3ListXml(xml, bucket).sort((a, b) => b.lastModified.localeCompare(a.lastModified));
}

export async function deleteFile(env: SystemEnv, namespace: string, bucket: string, key: string): Promise<boolean> {
  const res = await fetchService(env, "s3dfs", (origin) => {
    const url = new URL(objectUrl(origin, { bucket, key }));
    return {
      url,
      init: {
        method: "DELETE",
        headers: s3SignedHeaders(env, "DELETE", url, namespace),
      },
    };
  });
  if (res.status === 404) return false;
  if (!res.ok) throw new Error(`删除文件失败 ${bucket}/${key}：${res.status}`);
  return true;
}

export async function putFile(env: SystemEnv, namespace: string, bucket: string, key: string, body: Uint8Array | string): Promise<void> {
  const res = await fetchService(env, "s3dfs", (origin) => {
    const url = new URL(objectUrl(origin, { bucket, key }));
    return {
      url,
      init: {
        method: "PUT",
        headers: s3SignedHeaders(env, "PUT", url, namespace, body),
        body: typeof body === "string" ? body : body,
      },
    };
  });
  if (!res.ok) throw new Error(`文件没有写进 ${namespace || "默认"}：${res.status}`);
}

/** 条件写：期望的 ETag 对不上就失败，不覆盖别人刚写下的版本。 */
export async function putFileIfMatch(
  env: SystemEnv,
  namespace: string,
  bucket: string,
  key: string,
  body: Uint8Array | string,
  etag: string,
): Promise<void> {
  const res = await fetchService(env, "s3dfs", (origin) => {
    const url = new URL(objectUrl(origin, { bucket, key }));
    return {
      url,
      init: {
        method: "PUT",
        headers: { ...s3SignedHeaders(env, "PUT", url, namespace, body), "if-match": etag },
        body: typeof body === "string" ? body : body,
      },
    };
  });
  if (res.status === 412) throw new Error(`文件 ${key} 的版本已经变了，没有覆盖。`);
  if (!res.ok) throw new Error(`文件没有写进 ${namespace || "默认"}：${res.status}`);
}

export async function getFile(env: SystemEnv, namespace: string, bucket: string, key: string): Promise<string | null> {
  const res = await fetchService(env, "s3dfs", (origin) => {
    const url = new URL(objectUrl(origin, { bucket, key }));
    return {
      url,
      init: { headers: s3SignedHeaders(env, "GET", url, namespace) },
    };
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`文件没有读到 ${namespace || "默认"}/${key}：${res.status}`);
  return await res.text();
}

export async function headFile(
  env: SystemEnv,
  namespace: string,
  bucket: string,
  key: string,
): Promise<{ etag: string; bytes: number } | null> {
  const res = await fetchService(env, "s3dfs", (origin) => {
    const url = new URL(objectUrl(origin, { bucket, key }));
    return {
      url,
      init: {
        method: "HEAD",
        headers: s3SignedHeaders(env, "HEAD", url, namespace),
      },
    };
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`文件没有读到 ${namespace || "默认"}/${key}：${res.status}`);
  return { etag: (res.headers.get("etag") ?? "").replace(/"/g, ""), bytes: Number(res.headers.get("content-length") ?? "0") };
}

/** 追加写：读出现有内容再带条件写回去，版本变了就失败。 */
export async function appendFile(
  env: SystemEnv,
  namespace: string,
  bucket: string,
  key: string,
  extra: Uint8Array | string,
): Promise<void> {
  const current = await getFileBytes(env, namespace, bucket, key);
  const add = typeof extra === "string" ? new TextEncoder().encode(extra) : extra;
  if (!current) {
    await putFile(env, namespace, bucket, key, add);
    return;
  }
  const head = await headFile(env, namespace, bucket, key);
  const next = new Uint8Array(current.bytes.length + add.length);
  next.set(current.bytes, 0);
  next.set(add, current.bytes.length);
  if (!head?.etag) throw new Error(`文件 ${key} 没有版本号，不能追加。`);
  await putFileIfMatch(env, namespace, bucket, key, next, `"${head.etag}"`);
}

export async function getFileBytes(
  env: SystemEnv,
  namespace: string,
  bucket: string,
  key: string,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const res = await fetchService(env, "s3dfs", (origin) => {
    const url = new URL(objectUrl(origin, { bucket, key }));
    return {
      url,
      init: { headers: s3SignedHeaders(env, "GET", url, namespace) },
    };
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`文件没有读到 ${namespace || "默认"}/${key}：${res.status}`);
  const contentType = res.headers.get("content-type") || "application/octet-stream";
  return { bytes: new Uint8Array(await res.arrayBuffer()), contentType };
}

export async function submitTask(env: SystemEnv, namespace: string, input: {
  idempotencyKey: string;
  shell?: string;
  command?: string[];
  env?: Record<string, string>;
  label?: string;
  timeoutSec?: number;
  memoryMaxMb?: number;
  priority?: number;
  delaySec?: number;
  caller?: string;
  dependsOn?: string[];
  callbackUrl?: string;
}): Promise<{ job?: { id?: string; logKey?: string; resultKey?: string; status?: string; label?: string; timeoutSec?: number }; created?: boolean }> {
  const res = await fetchService(env, "stardust", (origin) => ({
    url: `${origin}/v1/jobs`,
    init: {
      method: "POST",
      headers: { "content-type": "application/json", ...auth(env) },
      body: JSON.stringify({ ...input, namespace }),
    },
  }));
  const text = await res.text();
  if (!res.ok) throw new Error(text || `任务没有提交到 ${namespace}`);
  return JSON.parse(text);
}

/** 读取工人心跳。是否匹配由 Mos 能力标签判断，原始状态仍留在 stardust。 */
export async function listWorkers(env: SystemEnv, signal?: AbortSignal): Promise<WorkerHeartbeat[]> {
  const res = await fetchService(env, "stardust", (origin) => ({
    url: `${origin}/v1/workers`,
    init: { headers: auth(env), signal },
  }));
  const text = await res.text();
  if (!res.ok) throw new Error(text || "工人没有列出来");
  const body = JSON.parse(text) as { workers?: WorkerHeartbeat[] };
  return Array.isArray(body.workers) ? body.workers : [];
}

/** 节点凭证（stardust 开启节点认证时）。没有返回 null。 */
export async function getNodeCredential<T>(env: SystemEnv, nodeId: string): Promise<T | null> {
  const res = await fetchService(env, "stardust", (origin) => ({
    url: `${origin}/v1/nodes/${encodeURIComponent(nodeId)}/credential`,
    init: { headers: auth(env) },
  }));
  if (res.status === 404) return null;
  const text = await res.text();
  if (!res.ok) throw new Error(text || `读不到 ${nodeId} 的节点凭证：${res.status}`);
  return (JSON.parse(text) as { credential: T }).credential;
}

export async function putNodeCredential(env: SystemEnv, credential: { nodeId: string }): Promise<void> {
  const res = await fetchService(env, "stardust", (origin) => ({
    url: `${origin}/v1/nodes/${encodeURIComponent(credential.nodeId)}/credential`,
    init: {
      method: "PUT",
      headers: { ...auth(env), "content-type": "application/json" },
      body: JSON.stringify(credential),
    },
  }));
  if (!res.ok) throw new Error(`${credential.nodeId} 的节点凭证没有交给 stardust：${res.status} ${await res.text()}`);
}

/** 吊销 nodeId 在 at 及以前签发的凭证。 */
export async function revokeNode(env: SystemEnv, nodeId: string, at: number): Promise<void> {
  const res = await fetchService(env, "stardust", (origin) => ({
    url: `${origin}/v1/nodes/${encodeURIComponent(nodeId)}/revoke`,
    init: {
      method: "POST",
      headers: { ...auth(env), "content-type": "application/json" },
      body: JSON.stringify({ at }),
    },
  }));
  if (!res.ok) throw new Error(`${nodeId} 没有吊销：${res.status} ${await res.text()}`);
}

export type JobProgress = {
  status?: string;
  exitCode?: number | null;
  lastError?: string | null;
  createdAt?: string | null;
  claimedAt?: string | null;
  executionStartedAt?: string | null;
  executionFinishedAt?: string | null;
  finishedAt?: string | null;
  updatedAt?: string | null;
};

export async function waitTask(env: SystemEnv, id: string, attempts = 40): Promise<JobProgress & { waitTimedOut?: boolean }> {
  let last: JobProgress = {};
  for (let i = 0; i < attempts; i += 1) {
    const got = await getTask(env, id) as { job?: JobProgress };
    last = got.job ?? {};
    const status = last.status;
    if (status === "succeeded" || status === "failed" || status === "cancelled" || status === "rejected") {
      return last;
    }
    await Bun.sleep(250);
  }
  return { ...last, waitTimedOut: true };
}

export async function listTasks(env: SystemEnv, namespace: string): Promise<unknown> {
  const res = await fetchService(env, "stardust", (origin) => ({
    url: `${origin}/v1/jobs?namespace=${encodeURIComponent(namespace)}`,
    init: { headers: auth(env) },
  }));
  const text = await res.text();
  if (!res.ok) throw new Error(text || "任务没有列出来");
  return JSON.parse(text);
}

export async function getTask(env: SystemEnv, id: string): Promise<unknown> {
  const res = await fetchService(env, "stardust", (origin) => ({
    url: `${origin}/v1/jobs/${encodeURIComponent(id)}`,
    init: { headers: auth(env) },
  }));
  const text = await res.text();
  if (!res.ok) throw new Error(text || `没有任务 ${id}`);
  return JSON.parse(text);
}

export async function cancelTask(env: SystemEnv, id: string): Promise<unknown> {
  const res = await fetchService(env, "stardust", (origin) => ({
    url: `${origin}/v1/jobs/${encodeURIComponent(id)}/cancel`,
    init: { method: "POST", headers: auth(env) },
  }));
  const text = await res.text();
  if (!res.ok) throw new Error(text || `任务没有取消 ${id}`);
  return JSON.parse(text);
}

export async function getTaskLog(env: SystemEnv, id: string): Promise<string> {
  const res = await fetchService(env, "stardust", (origin) => ({
    url: `${origin}/v1/jobs/${encodeURIComponent(id)}/log`,
    init: { headers: auth(env) },
  }));
  const text = await res.text();
  if (!res.ok) throw new Error(text || `没有任务日志 ${id}`);
  const body = JSON.parse(text) as { text?: string };
  return body.text ?? "";
}

export async function getTaskResult(env: SystemEnv, id: string): Promise<string> {
  const res = await fetchService(env, "stardust", (origin) => ({
    url: `${origin}/v1/jobs/${encodeURIComponent(id)}/result`,
    init: { headers: auth(env) },
  }));
  const text = await res.text();
  if (!res.ok) throw new Error(text || `没有任务结果 ${id}`);
  const body = JSON.parse(text) as { text?: string };
  return body.text ?? "";
}

export type CronJobRecord = {
  schema: 1;
  id: string;
  intervalSec: number;
  shell: string | null;
  command: string[] | null;
  program: string | null;
  lastRunAt: number;
  dailyAt?: string | null;
  weekdays?: boolean;
};

export async function listCrons(env: SystemEnv): Promise<CronJobRecord[]> {
  const res = await fetchService(env, "stardust", (origin) => ({
    url: `${origin}/v1/cron`,
    init: { headers: auth(env), signal: AbortSignal.timeout(5000) },
  }));
  if (res.status === 404) return [];
  const text = await res.text();
  if (!res.ok) throw new Error(text || "定时任务列表读取失败");
  const body = JSON.parse(text) as { crons?: CronJobRecord[] };
  return Array.isArray(body.crons) ? body.crons : [];
}

export async function putCron(env: SystemEnv, input: {
  id?: string;
  intervalSec?: number;
  dailyAt?: string | null;
  weekdays?: boolean;
  shell?: string | null;
  command?: string[] | null;
  program?: string | null;
}): Promise<CronJobRecord> {
  const res = await fetchService(env, "stardust", (origin) => ({
    url: `${origin}/v1/cron`,
    init: {
      method: "POST",
      headers: { "content-type": "application/json", ...auth(env) },
      body: JSON.stringify(input),
    },
  }));
  const text = await res.text();
  if (!res.ok) throw new Error(text || "创建定时任务失败");
  const body = JSON.parse(text) as { cron: CronJobRecord };
  return body.cron;
}

export async function deleteCron(env: SystemEnv, id: string): Promise<void> {
  const res = await fetchService(env, "stardust", (origin) => ({
    url: `${origin}/v1/cron/${encodeURIComponent(id)}`,
    init: { method: "DELETE", headers: auth(env) },
  }));
  if (!res.ok) throw new Error((await res.text()) || `删除定时任务失败 ${id}`);
}
