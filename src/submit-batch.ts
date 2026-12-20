import type { FileRef } from "./task-record.ts";

export type BatchJob = {
  program: string;
  idempotencyKey: string;
  inputs?: FileRef[];
  files?: FileRef[];
};

const MAX_JOBS = 500;
const PARALLEL = 8;

/** 先检查所有工作键，避免写了一半才发现无法安全地逐项重试。 */
export function parseBatchJobs(value: unknown): BatchJob[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_JOBS) {
    throw new Error(`jobs 需要包含 1 到 ${MAX_JOBS} 件任务。`);
  }
  const keys = new Set<string>();
  return value.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(`jobs[${index}] 需要任务对象。`);
    const { program, idempotencyKey, inputs, files, wait, waitSec } = item;
    if (typeof program !== "string" || !program.trim()) throw new Error(`jobs[${index}].program 需要清单路径。`);
    const key = typeof idempotencyKey === "string" ? idempotencyKey.trim() : "";
    if (!key || key.length > 200) throw new Error(`jobs[${index}].idempotencyKey 需要 1 到 200 个字符。`);
    if (keys.has(key)) throw new Error(`jobs[${index}].idempotencyKey 在同一批内重复。`);
    if (wait !== undefined || waitSec !== undefined) throw new Error(`jobs[${index}] 批量提交不等待执行结果。`);
    keys.add(key);
    return { program, idempotencyKey: key, inputs, files };
  });
}

export async function mapBatch<T>(jobs: BatchJob[], submit: (job: BatchJob) => Promise<T>): Promise<T[]> {
  const results: T[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, jobs.length) }, async () => {
    while (next < jobs.length) {
      const index = next++;
      results[index] = await submit(jobs[index]);
    }
  }));
  return results;
}

/** 批内合并并发读取。过期后刷新，刷新失败不回退到旧快照。 */
export function batchSnapshot<T>(load: () => Promise<T>, ttlMs = 5_000, now = Date.now): () => Promise<T> {
  let request: Promise<T> | undefined;
  let expires = 0;
  return () => {
    if (request && now() < expires) return request;
    expires = Infinity; // 先合并进行中的请求；成功或失败后才开始计时。
    request = Promise.resolve().then(load).finally(() => { expires = now() + ttlMs; });
    return request;
  };
}
