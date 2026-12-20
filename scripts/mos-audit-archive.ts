/**
 * 把超过保留期的审计归档到本地目录，并核对摘要链。
 * 用法：bun scripts/mos-audit-archive.ts [保留天数]
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { deleteRecord, getRecord, openClient, scanRecordKeys } from "../src/client.ts";
import { findAuditBreak } from "../src/audit-chain.ts";
import type { AuditEntry } from "../src/audit.ts";

const root = import.meta.dir + "/..";
const { env, namespace } = await openClient(root);
const days = Math.max(1, Number(process.argv[2] ?? env.MOS_AUDIT_KEEP_DAYS ?? "30") || 30);
const cutoff = Date.now() - days * 86_400_000;
const keys = await scanRecordKeys(env, namespace, "audit/", 5000);
const entries: Array<AuditEntry & { key: string }> = [];
for (const key of keys) {
  const raw = await getRecord(env, namespace, key);
  if (!raw) continue;
  entries.push({ ...(JSON.parse(raw) as AuditEntry), key });
}
entries.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
const broken = findAuditBreak(entries.filter((row) => row.digest));
if (broken) {
  console.error(`审计链断在 ${broken}`);
  process.exit(1);
}
const old = entries.filter((row) => row.at < cutoff);
const dest = path.join(root, "var/audit-archive", new Date().toISOString().slice(0, 10));
await mkdir(dest, { recursive: true });
await writeFile(path.join(dest, "audit.json"), JSON.stringify(old, null, 2));
for (const row of old) await deleteRecord(env, namespace, row.key);
console.log(`归档 ${old.length} 条到 ${dest}，保留 ${days} 天内的审计。`);
