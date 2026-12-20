/**
 * 从 mos-backup 写出的目录把记录写回。
 * 用法：bun scripts/mos-restore.ts <备份目录>
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { openClient, putRecord } from "../src/client.ts";

const root = import.meta.dir + "/..";
const dest = process.argv[2];
if (!dest) {
  console.error("用法：mos-restore <备份目录>");
  process.exit(1);
}
const { env } = await openClient(root);

async function restore(file: string) {
  const raw = JSON.parse(await readFile(path.join(dest, file), "utf8")) as {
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

const members = await restore("members.json");
const grants = await restore("grants.json");
const tasks = await restore("tasks.json");
const audit = await restore("audit.json");
console.log(`已写回 成员 ${members}，授权 ${grants}，任务 ${tasks}，审计 ${audit}。文件对象要另外从 s3dfs 备份恢复。`);
