/**
 * 命名空间配额。
 * 用法：bun scripts/mos-quota.ts get [命名空间]
 *       bun scripts/mos-quota.ts set <命名空间> concurrent=N cpuHours=N gpuHours=N storageMiB=N
 */
import { resolve } from "node:path";
import { openClient } from "../src/client.ts";
import { readQuota, writeQuota, type Quota } from "../src/quota.ts";

const root = resolve(import.meta.dir, "..");
const { env, namespace } = await openClient(root);
const [command = "get", ...args] = process.argv.slice(2);

try {
  if (command === "get") {
    const ns = args[0] || namespace;
    const quota = await readQuota(env, ns);
    console.log(quota ? JSON.stringify({ namespace: ns, ...quota }) : `${ns} 没有配额。`);
  } else if (command === "set") {
    const ns = args[0];
    if (!ns) throw new Error("用法：mos-quota set <命名空间> concurrent=N ...");
    const quota: Quota = {};
    for (const item of args.slice(1)) {
      const [key, raw] = item.split("=");
      const n = Number(raw);
      if (!["concurrent", "cpuHours", "gpuHours", "storageMiB"].includes(key ?? "") || !Number.isFinite(n) || n < 0) {
        throw new Error(`配额项不合法：${item}`);
      }
      (quota as Record<string, number>)[key!] = n;
    }
    await writeQuota(env, ns, quota);
    console.log(`${ns} 配额已写下`);
  } else {
    throw new Error("用法：mos-quota get [命名空间] | set <命名空间> concurrent=N cpuHours=N gpuHours=N storageMiB=N");
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
