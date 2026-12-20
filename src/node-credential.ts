/**
 * 节点凭证的 Mos 一侧：集群 CA、本机节点密钥、签发。
 * 凭证格式和核对在 stardust 的 node-auth 里，这里只调用它签发。
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Member } from "./membership.ts";
import { workerLabels } from "./task-placement.ts";
import {
  issueCredential,
  publicKeyToBase64,
  type NodeCredential,
} from "../deps/stardust/packages/core/src/coord/node-auth.ts";

export type { NodeCredential };

const DAY = 86_400_000;

/** 节点认证是否开启：配了 CA 公钥就开启。 */
export function nodeAuthEnabled(env: Record<string, string | undefined>): boolean {
  return Boolean(env.MOS_NODE_CA?.trim());
}

export function caKeyFile(root: string, env: Record<string, string | undefined>): string {
  return path.resolve(root, env.MOS_NODE_CA_KEY_FILE?.trim() || "var/ca/node-ca.key");
}

export function nodeKeyFile(root: string, env: Record<string, string | undefined>): string {
  return path.resolve(root, env.MOS_NODE_KEY_FILE?.trim() || "var/node/node.key");
}

function writeSecret(file: string, pem: string): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, pem, { mode: 0o600, flag: "wx" });
  chmodSync(file, 0o600);
}

/** 读本机密钥，没有就生成一把（Ed25519，只本人可读）。 */
export function loadOrCreateKey(file: string): KeyObject {
  if (!existsSync(file)) {
    const { privateKey } = generateKeyPairSync("ed25519");
    writeSecret(file, privateKey.export({ format: "pem", type: "pkcs8" }).toString());
  }
  return createPrivateKey(readFileSync(file, "utf8"));
}

export function loadKey(file: string): KeyObject | null {
  return existsSync(file) ? createPrivateKey(readFileSync(file, "utf8")) : null;
}

export function publicKeyOf(privateKey: KeyObject): string {
  return publicKeyToBase64(createPublicKey(privateKey));
}

/**
 * 本机能签发吗：有 CA 私钥，且和配置里的 CA 公钥配对。
 * 不配对时报错，免得签出一批谁都不认的凭证。
 */
export function loadCa(root: string, env: Record<string, string | undefined>): KeyObject | null {
  const key = loadKey(caKeyFile(root, env));
  if (!key) return null;
  if (publicKeyOf(key) !== env.MOS_NODE_CA?.trim()) {
    throw new Error(`${caKeyFile(root, env)} 和 MOS_NODE_CA 不是一对。请检查配置，或把 MOS_NODE_CA 改成 mos-member ca 打印的公钥。`);
  }
  return key;
}

export function credentialDays(env: Record<string, string | undefined>): number {
  const days = Number(env.MOS_NODE_CRED_DAYS || "30");
  if (!Number.isFinite(days) || days <= 0 || days > 365) throw new Error("MOS_NODE_CRED_DAYS 要在 1 到 365 之间。");
  return days;
}

export function issueNodeCredential(
  ca: KeyObject,
  input: { nodeId: string; publicKey: string; now: number; days: number; labels?: string[] },
): NodeCredential {
  return issueCredential(ca, {
    nodeId: input.nodeId,
    publicKey: input.publicKey,
    issuedAt: input.now,
    expiresAt: input.now + input.days * DAY,
    ...(input.labels ? { labels: input.labels } : {}),
  });
}

/**
 * 凭证允许的标签：按核定容量生成的 Mos 标签，加上运维自己配的标签。
 * 没有核定容量（旧成员）时不限，返回 undefined。
 */
export function credentialLabels(member: Member): string[] | undefined {
  if (!member.capacity || !member.platform) return undefined;
  const mos = workerLabels({ id: member.id, ...member.platform, capacity: member.capacity });
  return [...new Set([...mos, ...(member.extraLabels ?? [])])].sort();
}

/** 还剩不到 1/4 有效期，或公钥、允许的标签变了，就该重签。 */
export function needsRenewal(
  cred: NodeCredential | null,
  publicKey: string,
  now: number,
  labels?: string[],
): boolean {
  if (!cred || cred.publicKey !== publicKey) return true;
  if (JSON.stringify(cred.labels) !== JSON.stringify(labels)) return true;
  return cred.expiresAt - now < (cred.expiresAt - cred.issuedAt) / 4;
}
