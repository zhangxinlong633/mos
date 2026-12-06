/** 本机 GUI 提交：写任务账，并可挂住浏览器入口供驾驶台打开。 */
import path from "node:path";
import { putRecord, type SystemEnv } from "../client.ts";
import { businessIdempotencyKey } from "../idempotency.ts";
import { guiTransportOf, hostOs, type Program } from "../place.ts";
import { buildTaskRecord, type FileRef } from "../task-record.ts";
import { detectGuiCapability } from "./capability.ts";
import { runCommandWithGui } from "./session.ts";

function resolveCommand(root: string, command: string[]): string[] {
  return command.map((part, index) => {
    if (index === 0) return part;
    if (part.startsWith("src/") || part.startsWith("programs/") || part.startsWith("scripts/")) {
      return path.resolve(root, part);
    }
    return part;
  });
}

export async function submitGuiLocal(input: {
  root: string;
  env: SystemEnv;
  namespace: string;
  program: Program;
  programPath: string;
  inputs?: FileRef[];
  files?: FileRef[];
  idempotencyKey?: string;
  /** 程序结束后入口页再挂住多少秒。驾驶台进程内建议数分钟。 */
  uiHoldSec?: number;
  /** 无 url 时也起浏览器入口页（local 任务给平板看说明）。 */
  ensurePortal?: boolean;
  /** 是否等挂住结束再返回（CLI 用 true；网关用 false）。 */
  awaitUiHold?: boolean;
}): Promise<{
  job: { id: string; status: "succeeded"; program: string };
  created: true;
  idempotencyKey: string;
  ui: { kind: string; url?: string; note: string; display?: string; rfbPort?: number };
}> {
  const inputs = input.inputs ?? [];
  const files = input.files ?? [];
  const transport = guiTransportOf(input.program);
  const command = resolveCommand(input.root, input.program.command ?? []);
  const idempotencyKey = businessIdempotencyKey({
    program: input.program.name,
    explicit: input.idempotencyKey,
    inputs,
    files,
  });
  const holdDefault = transport === "webrtc" || transport === "vnc" ? 4 : 0;
  const ran = await runCommandWithGui({
    command,
    transport,
    timeoutSec: 180,
    uiHoldSec: input.uiHoldSec ?? holdDefault,
    ensurePortal: input.ensurePortal === true,
    awaitUiHold: input.awaitUiHold !== false,
  });
  if (ran.exitCode !== 0) {
    throw new Error(`GUI 任务退出码 ${ran.exitCode}。${ran.ui.note}\n${ran.log}`.trim());
  }
  const jobId = `gui_${Date.now().toString(36)}`;
  await putRecord(input.env, input.namespace, `node/local`, JSON.stringify({
    id: "local",
    os: hostOs(),
    arch: process.arch,
    gui: detectGuiCapability(),
  }));
  await putRecord(input.env, input.namespace, `task/${jobId}`, JSON.stringify(buildTaskRecord({
    id: jobId,
    program: input.program.name,
    namespace: input.namespace,
    node: "local",
    inputs,
    files,
    outputs: {
      bucket: "stardust",
      log: `gui/${jobId}/log`,
      result: `gui/${jobId}/result`,
    },
    ui: ran.ui,
  })));
  return {
    job: { id: jobId, status: "succeeded", program: input.program.name },
    created: true,
    idempotencyKey,
    ui: ran.ui,
  };
}
