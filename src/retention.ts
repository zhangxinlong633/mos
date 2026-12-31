/**
 * 历史任务与审计记录的自动归档与清理：
 * - 只归档已进入终态（succeeded/failed/cancelled/rejected）且超过保留期的任务记录，
 *   且始终保留最新的 keepMin 条任务记录供控制台近况展示；
 * - 归档写出带 SHA-256 校验的 archive.json 后再从 KVDB 删除，防止数据未落盘即删。
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { inferState, type TaskRecord } from "./task-record.ts";

export type TaskRowEntry = {
  key: string;
  raw: string;
  record: TaskRecord;
  timestampMs: number;
};

const TERMINAL_STATES = new Set(["succeeded", "failed", "cancelled", "rejected"]);

export function taskTimestampMs(record: TaskRecord): number {
  const rec = record as TaskRecord & { updatedAt?: string; createdAt?: string; finishedAt?: string };
  for (const field of [rec.finishedAt, rec.updatedAt, rec.createdAt]) {
    if (!field) continue;
    const t = Date.parse(field);
    if (Number.isFinite(t)) return t;
  }
  return 0;
}

/** 挑出可安全归档的过期终态任务记录：绝不删在途任务，且至少保留最新的 keepMin 条。 */
export function selectExpiredTasks(
  entries: TaskRowEntry[],
  opts: { cutoffMs: number; keepMin: number },
): TaskRowEntry[] {
  const keepMin = Math.max(0, Math.floor(opts.keepMin));
  const sortedNewestFirst = [...entries].sort((a, b) => b.timestampMs - a.timestampMs || b.key.localeCompare(a.key));
  const candidates = sortedNewestFirst.slice(keepMin);
  return candidates.filter((entry) => {
    const st = inferState(entry.record);
    if (!TERMINAL_STATES.has(st)) return false;
    return entry.timestampMs > 0 && entry.timestampMs < opts.cutoffMs;
  });
}

export async function writeChecksummedArchive(
  destDir: string,
  fileName: string,
  payload: unknown,
): Promise<{ filePath: string; sha256: string; bytes: number }> {
  await mkdir(destDir, { recursive: true });
  const text = JSON.stringify(payload, null, 2);
  const sha256 = createHash("sha256").update(text).digest("hex");
  const filePath = path.join(destDir, fileName);
  await writeFile(filePath, text);
  await writeFile(`${filePath}.sha256`, `${sha256}  ${fileName}\n`);
  return { filePath, sha256, bytes: Buffer.byteLength(text) };
}
