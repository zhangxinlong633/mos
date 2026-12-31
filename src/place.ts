// 按程序标记在集群里找节点。找不到就给出给提交者的说明。
import { hasResources, resourceText, validateResources, type Capacity, type Resources } from "./resources.ts";

export type UiMode = "desktop";
export type UiTransport = "local" | "vnc" | "webrtc" | "rdp";

export type GuiCapability = {
  /** 本机登录会话上直接弹窗（仅该工人显示器前的人能看见）。 */
  local: boolean;
  /** 私有显示 + VNC（Linux Xvfb/Wayland 路径的过渡外送）。 */
  vnc: boolean;
  /** 私有显示 + WebRTC。 */
  webrtc: boolean;
  /** Windows RemoteApp / RDP。 */
  rdp: boolean;
};

export type TaintEffect = "NoSchedule" | "PreferNoSchedule" | "NoExecute";

export type NodeTaint = {
  key: string;
  value?: string;
  effect: TaintEffect;
};

export type ProgramToleration = {
  key: string;
  value?: string;
  effect?: TaintEffect;
};

export type RuntimeProfile = "rt-deterministic" | "service" | "batch" | "agent";

export type Program = {
  name: string;
  os?: string;
  arch?: string;
  runtime?: string;
  runtimeProfile?: RuntimeProfile;
  module?: string;
  command?: string[];
  resources?: Resources;
  /** 单任务临时目录磁盘配额，单位 MiB。 */
  diskQuotaMiB?: number;
  /** stardust 单次执行时限，单位秒。 */
  timeoutSec?: number;
  /** 越小越先跑，-20 到 20。 */
  priority?: number;
  /** 高优先级任务排队超过该秒数后，允许抢占同规格低优先级运行中任务。 */
  preemptAfterSec?: number;
  delaySec?: number;
  dependsOn?: string[];
  /** wait：没有对得上的机器时排队；fail：立刻说明。默认 fail。 */
  waitPolicy?: "fail" | "wait";
  waitSec?: number;
  secrets?: string[];
  intervalSec?: number;
  model?: string;
  tools?: string[];
  allowNamespace?: string;
  /** 允许进入带污点隔离节点（如硬实时域、专用算力域）的容忍声明。 */
  tolerations?: ProgramToleration[];
  /** 桌面 GUI；声明后按 uiTransport 与节点能力匹配。 */
  ui?: UiMode;
  uiTransport?: UiTransport;
};

export type Node = {
  id: string;
  os: string;
  arch: string;
  wasm: boolean;
  gui?: GuiCapability;
  capacity?: Capacity;
  /** 来自 stardust 心跳：正在跑几件，共几个槽位。 */
  load?: { active: number; slots: number };
  remaining?: { cpu?: number; memoryMiB?: number; gpu?: number };
  rack?: string;
  zone?: string;
  block?: string;
  /** 节点污点（如硬实时 NoExecute、专用硬件 NoSchedule/PreferNoSchedule）。 */
  taints?: NodeTaint[];
};

export function hostOs(platform = process.platform): string {
  if (platform === "darwin") return "darwin";
  if (platform === "win32") return "windows";
  return platform;
}

/** 程序清单沿用常见发行包架构名；Node 的 x64/ia32 在这里归一。 */
export function hostArch(arch = process.arch): string {
  if (arch === "x64") return "amd64";
  if (arch === "ia32") return "386";
  return arch;
}

export function wantWasm(program: Program): boolean {
  return program.runtime === "wasm";
}

export function wantGui(program: Program): boolean {
  return program.ui === "desktop";
}

export function needOf(program: Program): { os: string; arch: string } {
  return {
    os: program.os?.trim() || "linux",
    arch: program.arch?.trim() || "any",
  };
}

export function guiTransportOf(program: Program): UiTransport {
  if (program.uiTransport) return program.uiTransport;
  return "local";
}

export function nodeSupportsTransport(node: Node, transport: UiTransport): boolean {
  const g = node.gui;
  if (!g) return false;
  if (transport === "local") return g.local;
  if (transport === "vnc") return g.vnc;
  if (transport === "webrtc") return g.webrtc || g.vnc; // 过渡：有 VNC 私有屏时可先当 webrtc 请求的后端
  if (transport === "rdp") return g.rdp;
  return false;
}

export function toleratesTaint(tolerations: ProgramToleration[] | undefined, taint: NodeTaint): boolean {
  if (!tolerations?.length) return false;
  return tolerations.some((t) =>
    (t.key === taint.key || t.key === "*") &&
    (t.effect === undefined || t.effect === taint.effect) &&
    (t.value === undefined || t.value === taint.value),
  );
}

/** 解析环境变量中的节点污点列表，例如 "rt-deterministic:NoExecute,dedicated=wms:NoSchedule"。 */
export function parseNodeTaints(raw: string | undefined): NodeTaint[] {
  if (!raw?.trim()) return [];
  const out: NodeTaint[] = [];
  for (const part of raw.split(",")) {
    const item = part.trim();
    if (!item) continue;
    const colon = item.lastIndexOf(":");
    if (colon <= 0) continue;
    const left = item.slice(0, colon).trim();
    const effect = item.slice(colon + 1).trim();
    if (effect !== "NoSchedule" && effect !== "PreferNoSchedule" && effect !== "NoExecute") continue;
    const eq = left.indexOf("=");
    const key = (eq >= 0 ? left.slice(0, eq) : left).trim();
    const value = eq >= 0 ? left.slice(eq + 1).trim() : undefined;
    if (!key || !/^[\w.-]+$/.test(key)) continue;
    if (value !== undefined && (!value || !/^[\w.-]+$/.test(value))) continue;
    out.push(value !== undefined ? { key, value, effect } : { key, effect });
  }
  return out;
}

/** 返回阻断该程序进入此节点的首个硬污点（NoSchedule / NoExecute），无阻断返回 null。 */
export function blockedByHardTaint(program: Program, node: Node): NodeTaint | null {
  for (const taint of node.taints ?? []) {
    if ((taint.effect === "NoSchedule" || taint.effect === "NoExecute") && !toleratesTaint(program.tolerations, taint)) {
      return taint;
    }
  }
  return null;
}

/** 软污点与 GPU 稀缺资源保护惩罚分：0 为最佳，分数越高越靠后，仅在无更好节点时才会兜底溢出。 */
export function softTaintPenalty(program: Program, node: Node): number {
  let penalty = 0;
  for (const taint of node.taints ?? []) {
    if (taint.effect === "PreferNoSchedule" && !toleratesTaint(program.tolerations, taint)) {
      penalty += 1;
    }
  }
  const wantsGpu = (program.resources?.gpu ?? 0) > 0;
  const hasGpu = (node.capacity?.gpu ?? 0) > 0;
  if (!wantsGpu && hasGpu && !toleratesTaint(program.tolerations, { key: "mos.gpu", effect: "PreferNoSchedule" })) {
    penalty += 1;
  }
  return penalty;
}

function fitsIgnoringTaints(program: Program, node: Node): boolean {
  if (program.resources !== undefined) {
    validateResources(program.resources);
    if (!hasResources(node.capacity, program.resources)) return false;
    if (node.remaining) {
      if (program.resources.cpu && node.remaining.cpu !== undefined && node.remaining.cpu < program.resources.cpu) return false;
      if (program.resources.memoryMiB && node.remaining.memoryMiB !== undefined && node.remaining.memoryMiB < program.resources.memoryMiB) return false;
      if (program.resources.gpu && node.remaining.gpu !== undefined && node.remaining.gpu < program.resources.gpu) return false;
    }
  }
  const need = needOf(program);
  const osOk = need.os === "any" || node.os === need.os;
  const archOk = need.arch === "any" || node.arch === need.arch;
  if (!osOk || !archOk) return false;
  if (wantWasm(program) && !node.wasm) return false;
  if (wantGui(program) && !nodeSupportsTransport(node, guiTransportOf(program))) return false;
  return true;
}

export function fits(program: Program, node: Node): boolean {
  if (!fitsIgnoringTaints(program, node)) return false;
  if (blockedByHardTaint(program, node)) return false;
  return true;
}

export function select(program: Program, nodes: Node[]): Node | null {
  if (!nodes.length && program.resources !== undefined) validateResources(program.resources);
  return nodes.find((node) => fits(program, node)) ?? null;
}

export function explain(program: Program, nodes: Node[]): string | null {
  if (select(program, nodes)) return null;
  const have = nodes.map((node) => {
    const gui = node.gui
      ? ` gui=${(["local", "vnc", "webrtc", "rdp"] as const).filter((k) => node.gui?.[k]).join("|") || "无"}`
      : "";
    const capacity = program.resources ? ` ${node.capacity ? resourceText(node.capacity) : "未上报资源"}` : "";
    return `${node.id} ${node.os}/${node.arch}${node.wasm ? " wasm" : ""}${gui}${capacity}`;
  }).join("，");
  const here = have.length > 0 ? have : "无";
  if (wantWasm(program) && !nodes.some((node) => node.wasm)) {
    return `这份程序 ${program.name} 要 Wasm。集群没有开启 Wasm，现在不能跑。\n当前节点：${here}。`;
  }
  if (wantGui(program)) {
    const t = guiTransportOf(program);
    const anyGui = nodes.some((node) => node.gui && (node.gui.local || node.gui.vnc || node.gui.webrtc || node.gui.rdp));
    if (!anyGui) {
      return `这份程序 ${program.name} 要桌面 GUI。集群没有带 GUI 能力的节点，现在不能跑。\n当前节点：${here}。`;
    }
    return `这份程序 ${program.name} 要桌面 GUI（${t}）。集群里没有支持这种外送的节点，现在不能跑。\n当前节点：${here}。`;
  }
  const taintBlocked = nodes
    .filter((node) => fitsIgnoringTaints(program, node))
    .map((node) => blockedByHardTaint(program, node))
    .filter((t): t is NodeTaint => t !== null);
  if (taintBlocked.length > 0) {
    const keys = [...new Set(taintBlocked.map((t) => `${t.key}${t.value ? `=${t.value}` : ""}:${t.effect}`))].join("、");
    return `这份程序 ${program.name} 未声明对应污点容忍（${keys}），被隔离节点拒绝调度。\n当前节点：${here}。`;
  }
  const need = needOf(program);
  if (program.resources) {
    return `这份程序 ${program.name} 需要同一台 ${need.os}/${need.arch} 工人满足 ${resourceText(program.resources)}，没有符合条件的在线工人。\n当前节点：${here}。`;
  }
  return `这份程序 ${program.name} 需要 ${need.os}/${need.arch}。集群里没有这种节点，现在不能跑。\n当前节点：${here}。`;
}
