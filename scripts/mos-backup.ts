/**
 * 备份系统命名空间、业务命名空间里的全部关键记录，以及任务引用的 s3dfs 对象正文，并写出带 SHA-256 的 manifest.json。
 * 用法：bun scripts/mos-backup.ts [目录]
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createBackup } from "../src/backup.ts";
import { getFileBytes, getRecord, openClient, putFile, putRecord, scanRecordKeys } from "../src/client.ts";
import { systemNamespace } from "../src/namespace.ts";

const root = import.meta.dir + "/..";
const { env, namespace } = await openClient(root);
const dest = path.resolve(process.argv[2] || path.join(root, "var/backup", new Date().toISOString().replace(/[:.]/g, "-")));

const manifest = await createBackup(
  dest,
  {
    scanKeys: (ns, prefix, limit) => scanRecordKeys(env, ns, prefix, limit),
    getRecord: (ns, key) => getRecord(env, ns, key),
    putRecord: (ns, key, value) => putRecord(env, ns, key, value),
    getObject: async (ns, bucket, key) => (await getFileBytes(env, ns, bucket, key))?.bytes ?? null,
    putObject: async (ns, bucket, key, body) => { await putFile(env, ns, bucket, key, body); },
  },
  { systemNamespace: systemNamespace(env), namespace },
);

const summary = manifest.records.map((r) => `${r.file.replace(".json", "")} ${r.count}`).join("，");
await writeFile(path.join(dest, "README.txt"), [
  "恢复：bun scripts/mos-restore.ts <本目录>（恢复前会按 manifest.json 核对所有记录与对象的 SHA-256）。",
  "单机副本数为 1 时，这份备份不能代替多数确认。",
  `${summary}，对象 ${manifest.objects.length}。`,
].join("\n"));
console.log(`备份写到 ${dest}（${summary}，对象 ${manifest.objects.length}）`);
