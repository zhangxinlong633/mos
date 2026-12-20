/** 本机 GUI 提交：写任务账，并可挂住浏览器入口供驾驶台打开。 */
import os from "node:os";
import path from "node:path";
import { putRecord, type SystemEnv } from "../client.ts";
import { businessIdempotencyKey } from "../idempotency.ts";
import { buildNodeIdentity, localNodeId, nodeIdentityKey } from "../node-identity.ts";
import { guiTransportOf, hostArch, hostOs, type Program } from "../place.ts";
import { buildTaskRecord, type FileRef, type TaskRecord } from "../task-record.ts";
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
  if (input.program.resources !== undefined || input.program.timeoutSec !== undefined) {
    throw new Error("本机 GUI 不走分布式队列，不支持 resources 或 timeoutSec。");
  }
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
    // 失败也留账：驾驶台与值班要能看到这次 GUI 任务为何没成。
    const failedId = `gui_${Date.now().toString(36)}`;
    const failedAt = Date.now();
    const failedBase = buildTaskRecord({
      id: failedId,
      program: input.program.name,
      namespace: input.namespace,
      node: localNodeId(input.env),
      inputs,
      files,
      outputs: {
        bucket: "stardust",
        log: `gui/${failedId}/log`,
        result: `gui/${failedId}/result`,
      },
      ui: ran.ui,
      now: failedAt,
    });
    const failed: TaskRecord = {
      ...failedBase,
      state: "failed",
      verified: false,
      exitCode: ran.exitCode,
      startedAt: failedAt,
      finishedAt: failedAt,
      durationMs: 0,
      lastError: `GUI 任务退出码 ${ran.exitCode}`,
    };
    try {
      await putRecord(input.env, input.namespace, `task/${failedId}`, JSON.stringify(failed));
    } catch {
      // 记录写不进也不能掩盖原始失败
    }
    throw new Error(`GUI 任务退出码 ${ran.exitCode}。${ran.ui.note}\n${ran.log}`.trim());
  }
  const jobId = `gui_${Date.now().toString(36)}`;
  const now = Date.now();
  const base = buildTaskRecord({
    id: jobId,
    program: input.program.name,
    namespace: input.namespace,
    node: localNodeId(input.env),
    inputs,
    files,
    outputs: {
      bucket: "stardust",
      log: `gui/${jobId}/log`,
      result: `gui/${jobId}/result`,
    },
    ui: ran.ui,
    now,
  });
  // GUI 是同步跑完的：退出码已拿到，标记为已核实，避免停在 verifying。
  const done: TaskRecord = {
    ...base,
    state: "succeeded",
    verified: true,
    exitCode: 0,
    startedAt: now,
    finishedAt: Date.now(),
    durationMs: Date.now() - now,
  };
  await putRecord(input.env, input.namespace, `task/${jobId}`, JSON.stringify(done));
  await putRecord(
    input.env,
    input.namespace,
    nodeIdentityKey(localNodeId(input.env)),
    JSON.stringify(buildNodeIdentity({
      nodeId: localNodeId(input.env),
      os: hostOs(),
      arch: hostArch(),
      hostname: os.hostname(),
      capabilities: { wasm: input.env.WASM === "1", gui: detectGuiCapability() },
    })),
  );
  return {
    job: { id: jobId, status: "succeeded", program: input.program.name },
    created: true,
    idempotencyKey,
    ui: ran.ui,
  };
}
