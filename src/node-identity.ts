/**
 * 统一节点身份。
 *
 * dleveldb、s3dfs、stardust 各自都记自己的节点信息，Mos 这里只留一份
 * 供派发与值班使用的身份：系统、CPU、能力、心跳。指纹只由稳定字段算出，
 * 不含心跳时间，便于判断「重启后还是不是同一台」。
 */
import { createHash } from "node:crypto";
import type { GuiCapability } from "./place.ts";

export type NodeCapabilities = {
  wasm: boolean;
  /** 已接上的 GUI 外送方式。 */
  gui: string[];
};

export type NodeIdentity = {
  nodeId: string;
  os: string;
  arch: string;
  hostname: string;
  capabilities: NodeCapabilities;
  /** 稳定字段的指纹，重启不变；换系统或换能力会变。 */
  fingerprint: string;
  lastHeartbeat: number;
};

export type NodeIdentityInput = {
  nodeId: string;
  os: string;
  arch: string;
  hostname: string;
  capabilities: { wasm: boolean; gui?: string[] };
  now?: number;
};

const GUI_KEYS = ["local", "vnc", "webrtc", "rdp"] as const;

/** 把能力对象规范化成固定顺序的列表，避免顺序不同导致指纹漂移。 */
export function normalizeGui(gui: GuiCapability | string[] | undefined): string[] {
  if (!gui) return [];
  if (Array.isArray(gui)) {
    return GUI_KEYS.filter((key) => gui.includes(key));
  }
  return GUI_KEYS.filter((key) => gui[key] === true);
}

export function fingerprintOf(input: {
  nodeId: string;
  os: string;
  arch: string;
  hostname: string;
  capabilities: { wasm: boolean; gui?: string[] };
}): string {
  const parts = [
    input.nodeId,
    input.os,
    input.arch,
    input.hostname,
    input.capabilities.wasm ? "wasm" : "no-wasm",
    normalizeGui(input.capabilities.gui).join("|"),
  ];
  return `sha256:${createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 32)}`;
}

export function buildNodeIdentity(input: NodeIdentityInput): NodeIdentity {
  const capabilities: NodeCapabilities = {
    wasm: input.capabilities.wasm,
    gui: normalizeGui(input.capabilities.gui),
  };
  return {
    nodeId: input.nodeId,
    os: input.os,
    arch: input.arch,
    hostname: input.hostname,
    capabilities,
    fingerprint: fingerprintOf({ ...input, capabilities }),
    lastHeartbeat: input.now ?? Date.now(),
  };
}

/** 记录键：命名空间里的 node/<id>。 */
export function nodeIdentityKey(nodeId: string): string {
  return `node/${nodeId}`;
}

/** 心跳太旧视为失联。 */
export function isStale(identity: NodeIdentity, now: number, ttlMs = 90_000): boolean {
  return now - identity.lastHeartbeat > ttlMs;
}
