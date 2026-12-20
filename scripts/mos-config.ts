/**
 * 集群配置放在系统命名空间 config/cluster，带版本号。
 * 用法：bun scripts/mos-config.ts get
 *       bun scripts/mos-config.ts set KEY=VALUE
 */
import { getRecordVersioned, openClient, putRecordIf } from "../src/client.ts";
import { systemNamespace } from "../src/namespace.ts";

const root = import.meta.dir + "/..";
const { env } = await openClient(root);
const ns = systemNamespace(env);
const key = "config/cluster";
const cmd = process.argv[2] ?? "get";
const current = await getRecordVersioned(env, ns, key);
const body = current ? JSON.parse(current.body) as { version: number; values: Record<string, string> } : { version: 0, values: {} };

if (cmd === "get") {
  console.log(JSON.stringify(body, null, 2));
  process.exit(0);
}
if (cmd === "set") {
  const pair = process.argv[3] ?? "";
  const eq = pair.indexOf("=");
  if (eq < 1) throw new Error("用法：mos-config set KEY=VALUE");
  body.values[pair.slice(0, eq)] = pair.slice(eq + 1);
  body.version += 1;
  const ok = await putRecordIf(env, ns, key, JSON.stringify(body), current?.version ?? null);
  if (!ok) throw new Error("配置版本冲突，请重读后再写。");
  console.log(JSON.stringify(body, null, 2));
  process.exit(0);
}
throw new Error("命令只能是 get 或 set");
