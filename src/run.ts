import { forkProgram } from "./fork.ts";
import { hostArch, hostOs, wantWasm, type Node, type Program } from "./place.ts";
import { localNodeId } from "./node-identity.ts";
import { hostCapacity } from "./resources.ts";

const root = import.meta.dir + "/..";
const programPath = process.argv[2] ?? `${root}/programs/echo.json`;
const program = (await Bun.file(programPath).json()) as Program;
const nodes: Node[] = [{
  id: localNodeId(process.env),
  os: hostOs(),
  arch: hostArch(),
  wasm: process.env.WASM === "1",
  capacity: hostCapacity(),
}];
const needOs = program.os ?? "linux";
const needArch = program.arch ?? "any";
console.log(`program ${program.name} os=${needOs} arch=${needArch} runtime=${wantWasm(program) ? "wasm" : "fork"}`);
try {
  const outcome = await forkProgram(program, nodes, root);
  process.stdout.write(outcome.log);
  console.log(`fork on ${outcome.node.id} ${outcome.node.os}/${outcome.node.arch}`);
  console.log(`exit=${outcome.exitCode} isolation=process`);
  if (outcome.exitCode !== 0) process.exit(outcome.exitCode);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(2);
}
