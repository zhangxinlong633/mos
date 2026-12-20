// 输出本机节点编号，启动脚本用它作为 stardust 工人编号。
import { localNodeId } from "../src/node-identity.ts";

console.log(localNodeId(process.env));
