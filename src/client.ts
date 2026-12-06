// Mos 调用分布式 KVDB、分布式 S3DFS、分布式任务处理。每次都带上命名空间。
import { loadSystemEnv, mosNamespace } from "./namespace.ts";
import { isS3dfsHealthy } from "./ready.ts";

export type SystemEnv = Record<string, string>;

export async function openClient(root: string): Promise<{ env: SystemEnv; namespace: string }> {
  const env = await loadSystemEnv(root);
  return { env, namespace: mosNamespace(env) };
}

function auth(env: SystemEnv): Record<string, string> {
  return { authorization: `Bearer ${env.STARDUST_TOKEN ?? ""}` };
}

export async function putRecord(env: SystemEnv, namespace: string, key: string, body: Uint8Array | string): Promise<void> {
  const port = env.RECORD_PORT ?? "9820";
  const res = await fetch(`http://127.0.0.1:${port}/_dleveldb/kv/put`, {
    method: "POST",
    headers: {
      "x-dleveldb-namespace": namespace,
      "x-dleveldb-key": encodeURIComponent(key),
      "content-type": "application/octet-stream",
    },
    body: typeof body === "string" ? body : body,
  });
  if (!res.ok) throw new Error(`记录没有写进 ${namespace}：${res.status}`);
}

export async function getRecord(env: SystemEnv, namespace: string, key: string): Promise<string | null> {
  const port = env.RECORD_PORT ?? "9820";
  const res = await fetch(`http://127.0.0.1:${port}/_dleveldb/kv/get?key=${encodeURIComponent(key)}`, {
    headers: { "x-dleveldb-namespace": namespace },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`记录没有读到 ${namespace}/${key}：${res.status}`);
  return await res.text();
}

export async function s3dfsHealth(env: SystemEnv): Promise<{ ok: boolean; body: unknown }> {
  const port = env.S3DFS_API_PORT ?? "9000";
  try {
    const res = await fetch(`http://127.0.0.1:${port}/_s3dfs/health`, { signal: AbortSignal.timeout(2000) });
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

export async function putFile(env: SystemEnv, namespace: string, bucket: string, key: string, body: Uint8Array | string): Promise<void> {
  const port = env.S3DFS_API_PORT ?? "9000";
  const res = await fetch(`http://127.0.0.1:${port}/${bucket}/${key.split("/").map(encodeURIComponent).join("/")}`, {
    method: "PUT",
    headers: s3Headers(namespace),
    body: typeof body === "string" ? body : body,
  });
  if (!res.ok) throw new Error(`文件没有写进 ${namespace || "默认"}：${res.status}`);
}

export async function getFile(env: SystemEnv, namespace: string, bucket: string, key: string): Promise<string | null> {
  const port = env.S3DFS_API_PORT ?? "9000";
  const res = await fetch(`http://127.0.0.1:${port}/${bucket}/${key.split("/").map(encodeURIComponent).join("/")}`, {
    headers: s3Headers(namespace),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`文件没有读到 ${namespace || "默认"}/${key}：${res.status}`);
  return await res.text();
}

export async function submitTask(env: SystemEnv, namespace: string, input: {
  idempotencyKey: string;
  shell?: string;
  command?: string[];
}): Promise<unknown> {
  const port = env.STARDUST_API_PORT ?? "9740";
  const res = await fetch(`http://127.0.0.1:${port}/v1/jobs`, {
    method: "POST",
    headers: { "content-type": "application/json", ...auth(env) },
    body: JSON.stringify({ ...input, namespace }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(text || `任务没有提交到 ${namespace}`);
  return JSON.parse(text);
}

export async function listTasks(env: SystemEnv, namespace: string): Promise<unknown> {
  const port = env.STARDUST_API_PORT ?? "9740";
  const res = await fetch(`http://127.0.0.1:${port}/v1/jobs?namespace=${encodeURIComponent(namespace)}`, {
    headers: auth(env),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(text || "任务没有列出来");
  return JSON.parse(text);
}

export async function getTask(env: SystemEnv, id: string): Promise<unknown> {
  const port = env.STARDUST_API_PORT ?? "9740";
  const res = await fetch(`http://127.0.0.1:${port}/v1/jobs/${encodeURIComponent(id)}`, {
    headers: auth(env),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(text || `没有任务 ${id}`);
  return JSON.parse(text);
}

export async function cancelTask(env: SystemEnv, id: string): Promise<unknown> {
  const port = env.STARDUST_API_PORT ?? "9740";
  const res = await fetch(`http://127.0.0.1:${port}/v1/jobs/${encodeURIComponent(id)}/cancel`, {
    method: "POST",
    headers: auth(env),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(text || `任务没有取消 ${id}`);
  return JSON.parse(text);
}
