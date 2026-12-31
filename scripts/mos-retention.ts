/**
 * 历史任务与审计记录定期归档清理（防止长期运行 KVDB 记录膨胀）。
 * 用法：bun scripts/mos-retention.ts [--dry-run] [--task-days 30] [--audit-days 30] [--keep-tasks 200]
 */
import path from "node:path";
import { deleteRecord, getRecord, openClient, scanRecordKeys } from "../src/client.ts";
import { findAuditBreak } from "../src/audit-chain.ts";
import type { AuditEntry } from "../src/audit.ts";
import { selectExpiredTasks, taskTimestampMs, writeChecksummedArchive, type TaskRowEntry } from "../src/retention.ts";
import type { TaskRecord } from "../src/task-record.ts";

const root = path.resolve(import.meta.dir, "..");
const { env, namespace } = await openClient(root);
const dryRun = process.argv.includes("--dry-run");

function flagNum(name: string, fallback: number): number {
  const idx = process.argv.indexOf(name);
  if (idx < 0) return fallback;
  const v = Number(process.argv[idx + 1]);
  return Number.isFinite(v) && v >= 1 ? Math.floor(v) : fallback;
}

const taskDays = flagNum("--task-days", Number(env.MOS_TASK_KEEP_DAYS ?? "30") || 30);
const auditDays = flagNum("--audit-days", Number(env.MOS_AUDIT_KEEP_DAYS ?? "30") || 30);
const keepTasks = flagNum("--keep-tasks", Number(env.MOS_TASK_KEEP_MIN ?? "200") || 200);
const now = Date.now();
const stamp = new Date(now).toISOString().slice(0, 10);
const archiveDir = path.join(root, "var/archive", stamp);

async function loadBatch<T>(keys: string[], parse: (key: string, raw: string) => T | null): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < keys.length; i += 32) {
    const chunk = keys.slice(i, i + 32);
    const raws = await Promise.all(chunk.map((k) => getRecord(env, namespace, k).catch(() => null)));
    for (let j = 0; j < chunk.length; j += 1) {
      const raw = raws[j];
      if (!raw) continue;
      const parsed = parse(chunk[j]!, raw);
      if (parsed !== null) out.push(parsed);
    }
  }
  return out;
}

// 1. 历史终态任务归档
const taskKeys = await scanRecordKeys(env, namespace, "task/", 5000);
const taskEntries = await loadBatch<TaskRowEntry>(taskKeys, (key, raw) => {
  try {
    const record = JSON.parse(raw) as TaskRecord;
    return { key, raw, record, timestampMs: taskTimestampMs(record) };
  } catch {
    return null;
  }
});
const expiredTasks = selectExpiredTasks(taskEntries, {
  cutoffMs: now - taskDays * 86_400_000,
  keepMin: keepTasks,
});

// 2. 过期审计归档（删前校验哈希链）
const auditKeys = await scanRecordKeys(env, namespace, "audit/", 5000);
const auditEntries = await loadBatch<AuditEntry & { key: string }>(auditKeys, (key, raw) => {
  try {
    return { ...(JSON.parse(raw) as AuditEntry), key };
  } catch {
    return null;
  }
});
auditEntries.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
const broken = findAuditBreak(auditEntries.filter((row) => row.digest));
if (broken) {
  console.error(`审计摘要链断在 ${broken}，中止清理。`);
  process.exit(1);
}
const expiredAudits = auditEntries.filter((row) => row.at < now - auditDays * 86_400_000);

if (dryRun) {
  console.log(`[dry-run] 命名空间 ${namespace}：扫描任务 ${taskEntries.length} 条（可归档 ${expiredTasks.length} 条，保留至少 ${keepTasks} 条 / ${taskDays} 天）；扫描审计 ${auditEntries.length} 条（可归档 ${expiredAudits.length} 条，超过 ${auditDays} 天）。`);
  process.exit(0);
}

if (expiredTasks.length > 0) {
  const res = await writeChecksummedArchive(archiveDir, "tasks.json", expiredTasks.map((e) => ({ key: e.key, record: e.record })));
  for (const row of expiredTasks) await deleteRecord(env, namespace, row.key);
  console.log(`已归档清理任务 ${expiredTasks.length} 条 -> ${res.filePath} (sha256=${res.sha256.slice(0, 12)})`);
}
if (expiredAudits.length > 0) {
  const res = await writeChecksummedArchive(archiveDir, "audit.json", expiredAudits);
  for (const row of expiredAudits) await deleteRecord(env, namespace, row.key);
  console.log(`已归档清理审计 ${expiredAudits.length} 条 -> ${res.filePath} (sha256=${res.sha256.slice(0, 12)})`);
}
if (expiredTasks.length === 0 && expiredAudits.length === 0) {
  console.log(`命名空间 ${namespace}：无需归档（任务 ${taskEntries.length} 条，审计 ${auditEntries.length} 条）。`);
}
