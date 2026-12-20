/**
 * 滚动升级：排空本机工人，等任务跑完，自检，再恢复领取。
 * 用法：bun scripts/mos-upgrade.ts
 */
import { spawnSync } from "node:child_process";
import { openClient, listWorkers } from "../src/client.ts";
import { localNodeId } from "../src/node-identity.ts";
import { mosFetch } from "../src/tls-fetch.ts";
import { serviceOrigin } from "../src/client.ts";

const root = import.meta.dir + "/..";
const { env } = await openClient(root);
const id = localNodeId(env);
const token = env.STARDUST_TOKEN ?? "";

async function drain(on: boolean) {
  const res = await mosFetch(env, `${serviceOrigin(env, "stardust")}/v1/workers/${encodeURIComponent(id)}/drain`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ drain: on }),
  });
  if (!res.ok) throw new Error(await res.text());
}

await drain(true);
for (let i = 0; i < 60; i += 1) {
  const workers = await listWorkers(env);
  const me = workers.find((row) => row.id === id);
  if (!me || (me.active ?? 0) === 0) break;
  await Bun.sleep(1000);
}
const check = spawnSync("bun", ["scripts/task-storage-run.ts"], { cwd: root, encoding: "utf8" });
if (check.status !== 0) {
  console.error(check.stderr || check.stdout);
  console.error("自检失败，保持排空，请回滚这一台。");
  process.exit(1);
}
await drain(false);
console.log(`${id} 升级自检通过，已恢复领取。`);
