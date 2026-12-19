// 输出本机 stardust worker 应声明的 Mos 能力标签，由启动脚本放入 STARDUST_LABELS。
import { hostArch, hostOs } from "../src/place.ts";
import { workerLabels } from "../src/task-placement.ts";

const labels = workerLabels({
  id: process.env.STARDUST_WORKER_ID || "local",
  os: hostOs(),
  arch: hostArch(),
  wasm: process.env.WASM === "1",
});
console.log(labels.join(","));
