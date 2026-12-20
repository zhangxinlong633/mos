// 输出本机节点编号，启动脚本用它作为 stardust 工人编号。
import { localNodeId } from "../src/node-identity.ts";

try {
  console.log(localNodeId(process.env));
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
