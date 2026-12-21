/**
 * 每任务独立临时目录与字节配额（3.3）：
 * - 为每次任务执行创建隔离的临时目录（供任务通过 MOS_TASK_TMPDIR / TMPDIR 使用）；
 * - 支持按字节检查目录占用是否超出配额；
 * - 任务结束后自动清理临时目录。
 */
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";

export type TaskWorkdir = {
  dir: string;
  quotaBytes: number;
  usedBytes: () => Promise<number>;
  checkQuota: () => Promise<{ ok: boolean; usedBytes: number; quotaBytes: number }>;
  cleanup: () => Promise<void>;
};

/** 递归统计目录占用的总字节数。 */
export async function dirBytes(dir: string): Promise<number> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await dirBytes(full);
    } else if (entry.isFile()) {
      const info = await stat(full).catch(() => null);
      if (info) total += info.size;
    }
  }
  return total;
}

export async function createTaskWorkdir(
  baseDir: string,
  taskId: string,
  quotaMiB = 512,
): Promise<TaskWorkdir> {
  const safeId = taskId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "task";
  const dir = path.join(baseDir, `${safeId}-${Date.now().toString(36)}`);
  const quotaBytes = Math.max(1, quotaMiB) * 1024 * 1024;
  await mkdir(dir, { recursive: true });

  return {
    dir,
    quotaBytes,
    usedBytes: () => dirBytes(dir),
    async checkQuota() {
      const usedBytes = await dirBytes(dir);
      return { ok: usedBytes <= quotaBytes, usedBytes, quotaBytes };
    },
    async cleanup() {
      await rm(dir, { recursive: true, force: true });
    },
  };
}
