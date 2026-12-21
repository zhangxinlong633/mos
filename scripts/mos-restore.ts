/**
 * 从 mos-backup 写出的目录校验 SHA-256 并完整恢复记录与 s3dfs 对象正文。
 * 用法：bun scripts/mos-restore.ts <备份目录>
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { restoreBackup } from "../src/backup.ts";
import { getFileBytes, getRecord, openClient, putFile, putRecord, scanRecordKeys } from "../src/client.ts";

const root = import.meta.dir + "/..";
const dest = process.argv[2];
if (!dest) {
  console.error("用法：mos-restore <备份目录>");
  process.exit(1);
}
const { env } = await openClient(root);

if (existsSync(path.join(dest, "manifest.json"))) {
  const result = await restoreBackup(dest, {
    scanKeys: (ns, prefix, limit) => scanRecordKeys(env, ns, prefix, limit),
    getRecord: (ns, key) => getRecord(env, ns, key),
    putRecord: (ns, key, value) => putRecord(env, ns, key, value),
    getObject: async (ns, bucket, key) => (await getFileBytes(env, ns, bucket, key))?.bytes ?? null,
    putObject: async (ns, bucket, key, body) => { await putFile(env, ns, bucket, key, body); },
  });
  const summary = Object.entries(result.recordsRestored)
    .filter(([, n]) => n > 0)
    .map(([file, n]) => `${file.replace(".json", "")} ${n}`)
    .join("，");
  console.log(`已校验 ${result.verifiedFiles} 个文件并写回：${summary || "无记录"}，对象 ${result.objectsRestored}。`);
} else {
  // 兼容没有 manifest.json 的旧格式备份
  async function restoreLegacy(file: string) {
    const full = path.join(dest, file);
    if (!existsSync(full)) return 0;
    const raw = JSON.parse(await readFile(full, "utf8")) as {
      namespace: string;
      rows: Record<string, string | null>;
    };
    let n = 0;
    for (const [key, value] of Object.entries(raw.rows)) {
      if (value == null) continue;
      await putRecord(env, raw.namespace, key, value);
      n += 1;
    }
    return n;
  }
  const members = await restoreLegacy("members.json");
  const grants = await restoreLegacy("grants.json");
  const tasks = await restoreLegacy("tasks.json");
  const audit = await restoreLegacy("audit.json");
  console.log(`已写回（旧格式）成员 ${members}，授权 ${grants}，任务 ${tasks}，审计 ${audit}。`);
}
