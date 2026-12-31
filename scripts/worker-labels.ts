// 输出本机 stardust worker 应声明的 Mos 能力标签，由启动脚本放入 STARDUST_LABELS。
import { localNodeId } from "../src/node-identity.ts";
import { hostArch, hostOs, parseNodeTaints } from "../src/place.ts";
import { hostCapacity } from "../src/resources.ts";
import { workerLabels } from "../src/task-placement.ts";

if (process.env.STARDUST_LABELS?.split(",").some((label) => label.trim().startsWith("mos.cap."))) {
  throw new Error("mos.cap. 由 Mos 自动生成，请用 MOS_CPU、MOS_MEMORY_MIB、MOS_GPU 配置容量。");
}
const zone = (process.env.MOS_ZONE || process.env.MOS_BAY || "").trim() || undefined;
const taints = parseNodeTaints(process.env.MOS_TAINTS);
const labels = workerLabels({
  id: localNodeId(process.env),
  os: hostOs(),
  arch: hostArch(),
  wasm: process.env.WASM === "1",
  capacity: hostCapacity(),
  ...(zone ? { zone } : {}),
  ...(taints.length ? { taints } : {}),
});
const block = (process.env.S3DFS_BLOCK_NODE_ID || process.env.MOS_BLOCK_NODE_ID || "").trim();
if (block) labels.push(`mos.block.${block}`);
console.log(labels.join(","));
