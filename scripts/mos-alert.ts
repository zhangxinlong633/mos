/**
 * 值班告警：工人掉线、存储未就绪、核实失败。配了 MOS_ALERT_WEBHOOK 就 POST 出去。
 * 用法：bun scripts/mos-alert.ts
 */
import { listWorkers, openClient, s3dfsHealth } from "../src/client.ts";
import { summarizeWorkers } from "../src/worker-health.ts";

const root = import.meta.dir + "/..";
const { env } = await openClient(root);
const workers = summarizeWorkers(await listWorkers(env).catch(() => []));
const disk = await s3dfsHealth(env);
const alerts: string[] = [];
if (workers.offline > 0) alerts.push(`工人掉线 ${workers.offline} 台`);
if (!disk.ok) alerts.push("存储未就绪");
if (workers.skewed.length) alerts.push(`时钟偏差 ${workers.skewed.map((row) => row.id).join(",")}`);

if (!alerts.length) {
  console.log("没有告警。");
  process.exit(0);
}
const text = alerts.join("；");
console.log(text);
const hook = env.MOS_ALERT_WEBHOOK?.trim();
if (hook) {
  const res = await fetch(hook, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text, alerts, at: new Date().toISOString() }),
  });
  if (!res.ok) {
    console.error(`webhook ${res.status}`);
    process.exit(1);
  }
}
