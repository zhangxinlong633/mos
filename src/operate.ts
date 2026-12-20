// Neo Agent 运营入口：从标准输入读一条请求，交给 operator 执行。任务在 stardust，并带上 Mos 的命名空间。
import { openClient } from "./client.ts";
import { createOperator, type OperateRequest } from "./operator.ts";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of Bun.stdin.stream()) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

try {
  const root = import.meta.dir + "/..";
  const { env, namespace } = await openClient(root);
  const raw = ((await readStdin()).trim() || process.env.NEO_TOOL_ARGS || "").trim();
  const req = (raw ? JSON.parse(raw) : {}) as OperateRequest;
  const caller = env.MOS_CALLER?.trim() || process.env.MOS_CALLER?.trim() || process.env.MOS_ACTOR || "neo";
  console.log(await createOperator({ root, env, namespace, caller }).run(req));
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(2);
}
