/**
 * 集群密钥。
 * 用法：bun scripts/mos-secret.ts list
 *       bun scripts/mos-secret.ts set <名字> <值>
 *       bun scripts/mos-secret.ts drop <名字>
 */
import { resolve } from "node:path";
import { openClient } from "../src/client.ts";
import { dropSecret, listSecrets, putSecret } from "../src/secrets.ts";

const root = resolve(import.meta.dir, "..");
const { env } = await openClient(root);
const [command = "list", ...args] = process.argv.slice(2);

try {
  if (command === "list") {
    const names = await listSecrets(env);
    if (!names.length) console.log("还没有密钥。");
    for (const name of names) console.log(name);
  } else if (command === "set") {
    if (!args[0] || args[1] === undefined) throw new Error("用法：mos-secret set <名字> <值>");
    await putSecret(env, args[0], args[1]);
    console.log(`已写入密钥 ${args[0]}`);
  } else if (command === "drop") {
    await dropSecret(env, args[0] ?? "");
    console.log(`已去掉密钥 ${args[0]}`);
  } else {
    throw new Error("用法：mos-secret list | set <名字> <值> | drop <名字>");
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
