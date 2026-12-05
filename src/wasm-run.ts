// 仅在程序把 runtime 标成 wasm、并且节点开启了 Wasm 时由 fork 拉起。
import { spawnSync } from "node:child_process";
import path from "node:path";

const modulePath = process.argv[2];
const neoBin = process.argv[3] ?? process.env.DOS_NEO;
if (!modulePath || !neoBin) {
  console.error("usage: wasm-run <module.wasm> <neo>");
  process.exit(2);
}

const bytes = await Bun.file(modulePath).bytes();
let memory: WebAssembly.Memory;

function fdWrite(fd: number, iovs: number, iovsLen: number, nwritten: number): number {
  const view = new DataView(memory.buffer);
  let text = "";
  for (let i = 0; i < iovsLen; i++) {
    const base = iovs + i * 8;
    const ptr = view.getUint32(base, true);
    const len = view.getUint32(base + 4, true);
    text += new TextDecoder().decode(new Uint8Array(memory.buffer, ptr, len));
  }
  const out = fd === 2 ? process.stderr : process.stdout;
  out.write(text);
  view.setUint32(nwritten, new TextEncoder().encode(text).byteLength, true);
  return 0;
}

function neo(ptr: number, len: number): number {
  const prompt = new TextDecoder().decode(new Uint8Array(memory.buffer, ptr, len));
  const result = spawnSync(neoBin, ["--no-render", prompt], {
    cwd: path.dirname(neoBin),
    encoding: "utf8",
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) {
    process.stderr.write(`${result.error.message}\n`);
    return 1;
  }
  return result.status === 0 ? 0 : 1;
}

const instantiated = await WebAssembly.instantiate(bytes, {
  wasi_snapshot_preview1: { fd_write: fdWrite },
  dos: { neo },
});
const exported = instantiated.instance.exports.memory;
if (!(exported instanceof WebAssembly.Memory)) {
  console.error("模块没有导出 memory");
  process.exit(1);
}
memory = exported;
const start = instantiated.instance.exports._start;
if (typeof start !== "function") {
  console.error("模块没有导出 _start");
  process.exit(1);
}
start();
