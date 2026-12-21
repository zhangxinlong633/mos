// Matrix-OS 给 Neo 的受约束系统控制入口：从标准输入读 JSON，只跑白名单动作。
import path from "node:path";
import { openClient } from "../src/client.ts";
import { authzEnabled, requireGrant } from "../src/grant.ts";
import { planSystemControl } from "../src/neo-control.ts";
import { createOperator } from "../src/operator.ts";

const root = path.resolve(import.meta.dir, "..");
const chunks: Buffer[] = [];
for await (const chunk of Bun.stdin.stream()) chunks.push(Buffer.from(chunk));
const raw = Buffer.concat(chunks).toString("utf8").trim() || process.env.NEO_TOOL_ARGS?.trim() || "{}";

try {
  const { env, namespace } = await openClient(root);
  const input = JSON.parse(raw) as unknown;
  const plan = planSystemControl(input, { namespace });
  const caller = env.MOS_CALLER?.trim() || process.env.MOS_CALLER?.trim() || process.env.MOS_ACTOR?.trim() || "neo";
  const operator = createOperator({ root, env, namespace, actor: "neo", caller });
  if (authzEnabled(env)) {
    await requireGrant(env, { subject: caller, namespace: plan.namespace, need: plan.need });
  }
  const proc = Bun.spawn([process.execPath, path.join(root, plan.script), ...plan.args], {
    cwd: root,
    env: { ...process.env, MOS_CALLER: caller },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited]);
  if (code !== 0) {
    const why = (err || out || `退出码 ${code}`).trim().slice(0, 2000);
    if (plan.audit) await operator.audit({ action: `system.${plan.action}`, target: plan.target, ok: false, error: why });
    throw new Error(why);
  }
  if (plan.audit) {
    await operator.audit({ action: `system.${plan.action}`, target: plan.target, ok: true, detail: { namespace: plan.namespace } });
  }
  process.stdout.write(out);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(2);
}
