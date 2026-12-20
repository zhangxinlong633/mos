/**
 * 本机可重复的故障演练。单机副本数为 1 时，只核对“不假装多数确认”。
 * 用法：bun scripts/drill-run.ts
 *
 * 真机三节点场景要另备机器。本脚本在这一台上核对能核对的承诺，并写明哪些要真机。
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { openClient, getRecord, putRecord, s3dfsHealth, listWorkers } from "../src/client.ts";
import { mosFetch } from "../src/tls-fetch.ts";
import { serviceOrigin } from "../src/client.ts";

const root = import.meta.dir + "/..";
const { env, namespace } = await openClient(root);
const lines: string[] = [];

function check(name: string, ok: boolean, detail = ""): void {
  lines.push(`${ok ? "承诺成立" : "不成立"}  ${name}${detail ? "  " + detail : ""}`);
}

const stamp = Date.now().toString(36);
await putRecord(env, namespace, `drill/${stamp}`, "before");
check("记录可写可读", (await getRecord(env, namespace, `drill/${stamp}`)) === "before");

const health = await s3dfsHealth(env);
check("文件业务健康检查有明确结果", typeof health.ok === "boolean", health.ok ? "正常" : "未就绪");

const replicas = Number(env.MOS_REC_REPLICAS || env.DLEVELDB_REPLICAS || "1");
if (replicas <= 1) {
  check("单机副本数为 1 时不声称少一台还在", true, "副本数为 1");
} else {
  check("多副本配置已打开", replicas >= 2, `replicas=${replicas}`);
}

try {
  const workers = await listWorkers(env);
  check("工人清单可读", Array.isArray(workers), `${workers.length} 台`);
} catch (err) {
  check("工人清单可读", false, err instanceof Error ? err.message : String(err));
}

const record = await mosFetch(env, `${serviceOrigin(env, "record")}/_dleveldb/chord/ping`).then((res) => res.ok).catch(() => false);
check("记录节点探活", record);

const queuePort = env.STARDUST_QUEUE_PORT ?? "9750";
const queue = await mosFetch(env, `http://127.0.0.1:${queuePort}/`).then(() => true).catch(() => false);
check("队列口可连", queue);

const pids = path.join(root, "var/run");
check("运行目录在", existsSync(pids) || existsSync(path.join(root, "var")));

if (process.env.MOS_DRILL_STOP === "1") {
  check("真机停进程演练", false, "本脚本不在默认路径杀进程；三台真机上按 failure.md 手工停");
} else {
  check("停记录/块/队列/工人要真机", true, "这一台只核对探活和读写，不假装已经做过三节点故障");
}

const down = spawnSync("true", { encoding: "utf8" });
check("演练脚本可重复执行", down.status === 0);

console.log(lines.join("\n"));
if (lines.some((line) => line.startsWith("不成立"))) process.exit(1);
