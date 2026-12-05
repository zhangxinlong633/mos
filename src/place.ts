// 按程序标记在集群里找节点。找不到就给出给提交者的说明。

export type Program = {
  name: string;
  os?: string;
  arch?: string;
  runtime?: string;
  module?: string;
  command?: string[];
};

export type Node = {
  id: string;
  os: string;
  arch: string;
  wasm: boolean;
};

export function hostOs(platform = process.platform): string {
  if (platform === "darwin") return "darwin";
  if (platform === "win32") return "windows";
  return platform;
}

export function wantWasm(program: Program): boolean {
  return program.runtime === "wasm";
}

export function needOf(program: Program): { os: string; arch: string } {
  return { os: program.os ?? "linux", arch: program.arch ?? "any" };
}

export function fits(program: Program, node: Node): boolean {
  const need = needOf(program);
  const osOk = need.os === "any" || node.os === need.os;
  const archOk = need.arch === "any" || node.arch === need.arch;
  return osOk && archOk && (!wantWasm(program) || node.wasm);
}

export function select(program: Program, nodes: Node[]): Node | null {
  return nodes.find((node) => fits(program, node)) ?? null;
}

export function explain(program: Program, nodes: Node[]): string | null {
  if (select(program, nodes)) return null;
  const have = nodes.map((node) => `${node.id} ${node.os}/${node.arch}${node.wasm ? " wasm" : ""}`).join("，");
  const here = have.length > 0 ? have : "无";
  if (wantWasm(program) && !nodes.some((node) => node.wasm)) {
    return `这份程序 ${program.name} 要 Wasm。集群没有开启 Wasm，现在不能跑。\n当前节点：${here}。`;
  }
  const need = needOf(program);
  return `这份程序 ${program.name} 需要 ${need.os}/${need.arch}。集群里没有这种节点，现在不能跑。\n当前节点：${here}。`;
}
