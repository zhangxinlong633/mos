import { ProcessIsolate } from "../../stardust/packages/core/src/isolate/process.ts";
import type { JobRecord } from "../../stardust/packages/core/src/model.ts";
import { explain, select, wantWasm, type Node, type Program } from "./place.ts";

export type ForkOutcome = {
  node: Node;
  exitCode: number;
  log: string;
};

export async function forkProgram(program: Program, nodes: Node[], root: string): Promise<ForkOutcome> {
  const reason = explain(program, nodes);
  if (reason) throw new Error(reason);
  const node = select(program, nodes)!;
  const command = wantWasm(program)
    ? ["bun", `${root}/src/wasm-run.ts`, `${root}/wasm/${program.module ?? "hello.wasm"}`, "/Users/bruce/git/neoagent/neo"]
    : program.command;
  if (!command || command.length === 0) {
    throw new Error(`这份程序 ${program.name} 没有可执行的命令。`);
  }
  const needOs = program.os ?? "linux";
  const needArch = program.arch ?? "any";
  const job = {
    schema: 1,
    id: program.name,
    idempotencyKey: program.name,
    status: "running",
    shell: null,
    command,
    program: null,
    args: [],
    llm: null,
    env: { DOS_OS: needOs, DOS_ARCH: needArch, DOS_NODE: node.id },
    timeoutSec: wantWasm(program) ? 60 : 10,
    maxAttempts: 1,
    attempt: 1,
    visibilityTimeoutSec: 30,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    lease: null,
    lastError: null,
    exitCode: null,
    isolation: null,
    payloadKey: null,
    logKey: `jobs/${program.name}/log`,
    resultKey: `jobs/${program.name}/result`,
    errorKey: `jobs/${program.name}/error`,
    queueKey: null,
    priority: 0,
    notBefore: null,
    caller: "dos",
    dependsOn: [],
    callbackUrl: null,
    label: `os=${needOs}`,
    memoryMaxMb: null,
    cpuMaxSec: null,
  } satisfies JobRecord;
  const result = await new ProcessIsolate().run({
    job,
    payload: Buffer.alloc(0),
    signal: AbortSignal.timeout(wantWasm(program) ? 60_000 : 10_000),
    onLog: () => undefined,
    command,
  });
  return { node, exitCode: result.exitCode, log: result.log };
}
