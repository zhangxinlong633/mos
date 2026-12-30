/**
 * 集群备份与带 SHA-256 校验的完整恢复（4.5）：
 * 覆盖系统记录（成员、授权、密钥、用户、配额、配置）、业务记录（任务、审计、节点、预留）
 * 以及任务引用的 s3dfs 对象正文；恢复前先做全量摘要核对，损坏即拒。
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TaskRecord } from "./task-record.ts";

export type BackupRecordFile = {
  file: string;
  namespace: string;
  prefix: string;
  count: number;
  sha256: string;
};

export type BackupObjectEntry = {
  file: string;
  namespace: string;
  bucket: string;
  key: string;
  bytes: number;
  sha256: string;
};

export type BackupManifest = {
  version: 1;
  createdAt: string;
  systemNamespace: string;
  namespace: string;
  records: BackupRecordFile[];
  objects: BackupObjectEntry[];
};

export type BackupIO = {
  scanKeys(ns: string, prefix: string, limit: number): Promise<string[]>;
  getRecord(ns: string, key: string): Promise<string | null>;
  putRecord(ns: string, key: string, value: string): Promise<void>;
  getObject(ns: string, bucket: string, key: string): Promise<Uint8Array | null>;
  putObject(ns: string, bucket: string, key: string, body: Uint8Array): Promise<void>;
};

export function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

const SYSTEM_PREFIXES: { prefix: string; file: string }[] = [
  { prefix: "member/", file: "members.json" },
  { prefix: "grant/", file: "grants.json" },
  { prefix: "secret/", file: "secrets.json" },
  { prefix: "user/", file: "users.json" },
  { prefix: "quota/", file: "quotas.json" },
  { prefix: "config/", file: "configs.json" },
];

const BUSINESS_PREFIXES: { prefix: string; file: string }[] = [
  { prefix: "task/", file: "tasks.json" },
  { prefix: "audit/", file: "audit.json" },
  { prefix: "node/", file: "nodes.json" },
  { prefix: "reserve/", file: "reserves.json" },
];

/** 导出全量记录、任务引用对象正文及带摘要的 manifest.json。 */
export async function createBackup(
  dest: string,
  io: BackupIO,
  opts: { systemNamespace: string; namespace: string; now?: Date },
): Promise<BackupManifest> {
  await mkdir(dest, { recursive: true });
  const objectsDir = path.join(dest, "objects");
  await mkdir(objectsDir, { recursive: true });

  const records: BackupRecordFile[] = [];
  const taskRows: Record<string, string | null> = {};

  async function dumpPrefix(ns: string, prefix: string, file: string) {
    const keys = await io.scanKeys(ns, prefix, 5000).catch(() => [] as string[]);
    const rows: Record<string, string | null> = {};
    for (const key of keys) {
      const val = await io.getRecord(ns, key);
      rows[key] = val;
      if (file === "tasks.json") taskRows[key] = val;
    }
    const content = JSON.stringify({ namespace: ns, prefix, rows }, null, 2);
    await writeFile(path.join(dest, file), content);
    records.push({
      file,
      namespace: ns,
      prefix,
      count: Object.values(rows).filter((v) => v != null).length,
      sha256: sha256Hex(content),
    });
  }

  for (const item of SYSTEM_PREFIXES) {
    await dumpPrefix(opts.systemNamespace, item.prefix, item.file);
  }
  for (const item of BUSINESS_PREFIXES) {
    await dumpPrefix(opts.namespace, item.prefix, item.file);
  }

  const seen = new Set<string>();
  const objects: BackupObjectEntry[] = [];
  let seq = 0;

  for (const raw of Object.values(taskRows)) {
    if (!raw) continue;
    let record: TaskRecord;
    try {
      record = JSON.parse(raw) as TaskRecord;
    } catch {
      continue;
    }
    const refs: { bucket: string; key: string }[] = [...(record.inputs ?? []), ...(record.files ?? [])];
    if (record.outputs?.result) refs.push({ bucket: record.outputs.bucket, key: record.outputs.result });
    if (record.outputs?.log) refs.push({ bucket: record.outputs.bucket, key: record.outputs.log });

    for (const ref of refs) {
      const objNs = ref.bucket === "stardust" ? "" : opts.namespace;
      const dedup = `${objNs}\0${ref.bucket}\0${ref.key}`;
      if (seen.has(dedup)) continue;
      seen.add(dedup);
      const bytes = await io.getObject(objNs, ref.bucket, ref.key).catch(() => null);
      if (!bytes) continue;
      seq += 1;
      const fileName = `obj-${String(seq).padStart(5, "0")}.bin`;
      await writeFile(path.join(objectsDir, fileName), bytes);
      objects.push({
        file: `objects/${fileName}`,
        namespace: objNs,
        bucket: ref.bucket,
        key: ref.key,
        bytes: bytes.byteLength,
        sha256: sha256Hex(bytes),
      });
    }
  }

  const manifest: BackupManifest = {
    version: 1,
    createdAt: (opts.now ?? new Date()).toISOString(),
    systemNamespace: opts.systemNamespace,
    namespace: opts.namespace,
    records,
    objects,
  };
  await writeFile(path.join(dest, "manifest.json"), JSON.stringify(manifest, null, 2));
  return manifest;
}

export type RestoreResult = {
  recordsRestored: Record<string, number>;
  objectsRestored: number;
  verifiedFiles: number;
};

/**
 * 校验并恢复备份：
 * 1. 先核对 manifest 中所有记录文件与对象文件的 SHA-256；任一损坏即报错中止，不写脏数据；
 * 2. 校验全部通过后写回所有 KV 记录与 s3dfs 对象正文。
 */
export async function restoreBackup(
  dest: string,
  io: BackupIO,
): Promise<RestoreResult> {
  const manifestPath = path.join(dest, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as BackupManifest;
  if (manifest.version !== 1) {
    throw new Error(`不支持的备份清单版本：${String(manifest.version)}`);
  }

  // 第一阶段：全量读入并校验 SHA-256，防止中途发现损坏导致半恢复
  const parsedRecords: { file: string; namespace: string; rows: Record<string, string | null> }[] = [];
  for (const entry of manifest.records) {
    const content = await readFile(path.join(dest, entry.file), "utf8");
    const actual = sha256Hex(content);
    if (actual !== entry.sha256) {
      throw new Error(`备份文件 ${entry.file} 校验失败：期望 ${entry.sha256}，实际 ${actual}。恢复已中止。`);
    }
    const parsed = JSON.parse(content) as { namespace: string; rows: Record<string, string | null> };
    parsedRecords.push({ file: entry.file, namespace: parsed.namespace, rows: parsed.rows });
  }

  const loadedObjects: { entry: BackupObjectEntry; bytes: Uint8Array }[] = [];
  for (const entry of manifest.objects) {
    const buf = await readFile(path.join(dest, entry.file));
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    const actual = sha256Hex(bytes);
    if (actual !== entry.sha256) {
      throw new Error(`备份对象 ${entry.bucket}/${entry.key}（${entry.file}）校验失败：期望 ${entry.sha256}，实际 ${actual}。恢复已中止。`);
    }
    loadedObjects.push({ entry, bytes });
  }

  // 第二阶段：写回记录与对象正文
  const recordsRestored: Record<string, number> = {};
  for (const item of parsedRecords) {
    let n = 0;
    for (const [key, value] of Object.entries(item.rows)) {
      if (value == null) continue;
      await io.putRecord(item.namespace, key, value);
      n += 1;
    }
    recordsRestored[item.file] = n;
  }

  let objectsRestored = 0;
  for (const { entry, bytes } of loadedObjects) {
    await io.putObject(entry.namespace, entry.bucket, entry.key, bytes);
    objectsRestored += 1;
  }

  return {
    recordsRestored,
    objectsRestored,
    verifiedFiles: manifest.records.length + manifest.objects.length,
  };
}

const TIMESTAMP_BACKUP_DIR = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d+Z)?$/;

export type BackupVerifyResult = {
  ok: boolean;
  createdAt: string;
  namespace: string;
  recordsCount: number;
  objectsCount: number;
  verifiedFiles: number;
  totalObjectBytes: number;
};

/** 仅核对备份目录里所有记录与对象的 SHA-256，不写入线上 KVDB 或 s3dfs。 */
export async function verifyBackup(dest: string): Promise<BackupVerifyResult> {
  const manifestPath = path.join(dest, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as BackupManifest;
  if (manifest.version !== 1) {
    throw new Error(`不支持的备份清单版本：${String(manifest.version)}`);
  }
  let recordsCount = 0;
  for (const entry of manifest.records) {
    const content = await readFile(path.join(dest, entry.file), "utf8");
    const actual = sha256Hex(content);
    if (actual !== entry.sha256) {
      throw new Error(`备份文件 ${entry.file} 校验失败：期望 ${entry.sha256}，实际 ${actual}`);
    }
    recordsCount += entry.count;
  }
  let totalObjectBytes = 0;
  for (const entry of manifest.objects) {
    const buf = await readFile(path.join(dest, entry.file));
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    const actual = sha256Hex(bytes);
    if (actual !== entry.sha256) {
      throw new Error(`备份对象 ${entry.bucket}/${entry.key}（${entry.file}）校验失败：期望 ${entry.sha256}，实际 ${actual}`);
    }
    totalObjectBytes += bytes.byteLength;
  }
  return {
    ok: true,
    createdAt: manifest.createdAt,
    namespace: manifest.namespace,
    recordsCount,
    objectsCount: manifest.objects.length,
    verifiedFiles: manifest.records.length + manifest.objects.length,
    totalObjectBytes,
  };
}

export type BackupListEntry = {
  name: string;
  createdAt: string;
  namespace: string;
  recordsCount: number;
  objectsCount: number;
  totalObjectBytes: number;
  automatic: boolean;
};

/** 列出 var/backup/ 下全部带合法 manifest.json 的备份目录（按创建时间倒序）。 */
export async function listBackups(backupRoot: string): Promise<BackupListEntry[]> {
  const entries = await readdir(backupRoot, { withFileTypes: true }).catch(() => []);
  const out: BackupListEntry[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const manifest = JSON.parse(await readFile(path.join(backupRoot, entry.name, "manifest.json"), "utf8")) as BackupManifest;
      if (manifest.version !== 1) continue;
      out.push({
        name: entry.name,
        createdAt: manifest.createdAt,
        namespace: manifest.namespace,
        recordsCount: manifest.records.reduce((n, r) => n + (r.count || 0), 0),
        objectsCount: manifest.objects.length,
        totalObjectBytes: manifest.objects.reduce((n, o) => n + (o.bytes || 0), 0),
        automatic: TIMESTAMP_BACKUP_DIR.test(entry.name),
      });
    } catch {
      // 跳过无 manifest 的目录
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * 清理超出保留份数的自动时间戳备份目录，保留最新的 keep 份。
 * 手工命名的基线目录（例如 prelaunch-baseline）不匹配时间戳规则，不会被清理。
 */
export async function pruneBackups(
  backupRoot: string,
  keep: number,
): Promise<{ kept: string[]; removed: string[] }> {
  if (!Number.isInteger(keep) || keep < 1) {
    throw new Error(`keep 必须是正整数，收到 ${String(keep)}`);
  }
  const entries = await readdir(backupRoot, { withFileTypes: true }).catch(() => []);
  const timed = entries
    .filter((entry) => entry.isDirectory() && TIMESTAMP_BACKUP_DIR.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse();
  const kept = timed.slice(0, keep);
  const removed = timed.slice(keep);
  for (const name of removed) {
    await rm(path.join(backupRoot, name), { recursive: true, force: true });
  }
  return { kept, removed };
}
