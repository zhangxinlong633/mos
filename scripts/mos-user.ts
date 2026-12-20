/**
 * 本地账号。
 * 用法：bun scripts/mos-user.ts add <名字> <密码>
 *       bun scripts/mos-user.ts list
 */
import { resolve } from "node:path";
import { openClient } from "../src/client.ts";
import { listUsers, putUser } from "../src/login.ts";

const root = resolve(import.meta.dir, "..");
const { env } = await openClient(root);
const [command = "list", ...args] = process.argv.slice(2);

try {
  if (command === "list") {
    const names = await listUsers(env);
    if (!names.length) console.log("还没有账号。");
    for (const name of names) console.log(name);
  } else if (command === "add") {
    await putUser(env, args[0] ?? "", args[1] ?? "");
    console.log(`已写入账号 ${args[0]}`);
  } else {
    throw new Error("用法：mos-user list | add <名字> <密码>");
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
