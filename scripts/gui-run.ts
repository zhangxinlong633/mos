// 按本机 GUI 能力跑所有对得上的桌面例程。需要集群 up（写账）。
import { spawnSync } from "node:child_process";
import { detectGuiCapability } from "../src/gui/capability.ts";
import { getRecord, openClient, s3dfsHealth } from "../src/client.ts";
import { explain, fits, hostArch, hostOs, type Program } from "../src/place.ts";
import { localNodeId } from "../src/node-identity.ts";
import { s3dfsReadyMessage } from "../src/ready.ts";

const root = import.meta.dir + "/..";
const { env, namespace } = await openClient(root);

const health = await s3dfsHealth(env);
if (!health.ok) {
  console.error(s3dfsReadyMessage(false));
  process.exit(1);
}

const demos = [
  "programs/gui-demo.json",
  "programs/gui-notify.json",
  "programs/gui-page.json",
  "programs/gui-webrtc.json",
  "programs/gui-vnc.json",
  "programs/gui-rdp.json",
];

const node = {
  id: localNodeId(process.env),
  os: hostOs(),
  arch: hostArch(),
  wasm: false,
  gui: detectGuiCapability(),
};

const lines: string[] = [];
let failed = 0;

for (const programPath of demos) {
  const program = (await Bun.file(`${root}/${programPath}`).json()) as Program;
  if (!fits(program, node)) {
    const why = explain(program, [node]) ?? "不合";
    lines.push(`跳过  ${program.name}  ${why.split("\n")[0]}`);
    continue;
  }
  const child = spawnSync("bun", ["src/operate.ts"], {
    cwd: root,
    input: JSON.stringify({
      op: "submit",
      program: programPath,
      idempotencyKey: `${program.name}-${Date.now().toString(36)}`,
    }),
    encoding: "utf8",
  });
  const out = `${child.stdout ?? ""}${child.stderr ?? ""}`.trim();
  if (child.status !== 0) {
    failed += 1;
    lines.push(`未过  ${program.name}  ${out.slice(0, 200)}`);
    continue;
  }
  const id = out.match(/gui_[a-z0-9]+/)?.[0] ?? "";
  const raw = id ? await getRecord(env, namespace, `task/${id}`) : null;
  const ui = raw ? (JSON.parse(raw) as { ui?: { kind?: string; url?: string } }).ui : undefined;
  lines.push(`通过  ${program.name}  ${id}  ${ui?.kind ?? ""}${ui?.url ? " " + ui.url : ""}`);
}

console.log(lines.join("\n"));
console.log(failed ? `gui-run 有 ${failed} 个未过` : "gui-run ok");
process.exit(failed ? 1 : 0);
