/**
 * 备份系统命名空间和业务命名空间里的记录键，以及 s3dfs 上 mos 业务文件清单。
 * 用法：bun scripts/mos-backup.ts [目录]
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { getFileBytes, getRecord, openClient, scanRecordKeys } from "../src/client.ts";
import type { TaskRecord } from "../src/task-record.ts";
import { systemNamespace } from "../src/namespace.ts";

const root = import.meta.dir + "/..";
const { env, namespace } = await openClient(root);
const dest = path.resolve(process.argv[2] || path.join(root, "var/backup", new Date().toISOString().replace(/[:.]/g, "-")));
await mkdir(dest, { recursive: true });

async function dump(ns: string, prefix: string, file: string) {
  const keys = await scanRecordKeys(env, ns, prefix, 5000);
  const rows: Record<string, string | null> = {};
  for (const key of keys) rows[key] = await getRecord(env, ns, key);
  await writeFile(path.join(dest, file), JSON.stringify({ namespace: ns, prefix, rows }, null, 2));
  return keys.length;
}

const sys = systemNamespace(env);
const members = await dump(sys, "member/", "members.json");
const grants = await dump(sys, "grant/", "grants.json");
const tasks = await dump(namespace, "task/", "tasks.json");
const audit = await dump(namespace, "audit/", "audit.json");
const filesDir = path.join(dest, "objects");
await mkdir(filesDir, { recursive: true });
let objects = 0;
const taskDump = JSON.parse(await Bun.file(path.join(dest, "tasks.json")).text()) as { rows: Record<string, string | null> };
for (const raw of Object.values(taskDump.rows)) {
  if (!raw) continue;
  const record = JSON.parse(raw) as TaskRecord;
  const refs = [...(record.inputs ?? []), ...(record.files ?? [])];
  if (record.outputs?.result) refs.push({ bucket: record.outputs.bucket, key: record.outputs.result });
  for (const ref of refs) {
    const got = await getFileBytes(env, ref.bucket === "stardust" ? "" : namespace, ref.bucket, ref.key).catch(() => null);
    if (!got) continue;
    const name = `${ref.bucket}__${ref.key.replaceAll("/", "_")}`;
    await writeFile(path.join(filesDir, name), got.bytes);
    objects += 1;
  }
}
await writeFile(path.join(dest, "README.txt"), [
  "恢复：按 members.json / grants.json / tasks.json / audit.json 把记录写回对应命名空间。",
  "objects/ 里是任务引用到的对象正文。单机副本数为 1 时，这份备份不能代替多数确认。",
  `成员 ${members}，授权 ${grants}，任务 ${tasks}，审计 ${audit}，对象 ${objects}。`,
].join("\n"));
console.log(`备份写到 ${dest}`);
