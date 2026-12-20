/**
 * 节点之间的双向 TLS：证书由集群 CA（MOS_NODE_CA 那把 Ed25519）签发。
 * 节点自己的 TLS 密钥用 P-256：Bun 的 TLS（BoringSSL）握手默认不接受 Ed25519 证书，
 * 但能校验 Ed25519 签的证书链。证书和 CA 证书都是公开数据，可以明文分发，收到后核对。
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, X509Certificate, type KeyObject } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Member } from "./membership.ts";
import { buildCertificate, publicOf } from "./x509.ts";

type Env = Record<string, string | undefined>;
const DAY = 86_400_000;
const CA_NAME = "mos-cluster-ca";
/** CA 证书的字段固定，同一把 CA 私钥每次生成逐字节相同。 */
const CA_NOT_BEFORE = Date.UTC(2020, 0, 1);
const CA_NOT_AFTER = Date.UTC(2099, 11, 31);

export function tlsEnabled(env: Env): boolean {
  return env.MOS_TLS?.trim() === "1";
}

export type TlsFiles = { key: string; cert: string; ca: string };

export function tlsFiles(root: string, env: Env): TlsFiles {
  const dir = path.resolve(root, env.MOS_TLS_DIR?.trim() || "var/node");
  return { key: path.join(dir, "tls.key"), cert: path.join(dir, "tls.crt"), ca: path.join(dir, "ca.crt") };
}

export function tlsDays(env: Env): number {
  const days = Number(env.MOS_TLS_CERT_DAYS || "30");
  if (!Number.isFinite(days) || days <= 0 || days > 365) throw new Error("MOS_TLS_CERT_DAYS 要在 1 到 365 之间。");
  return days;
}

/** 本机 TLS 私钥（P-256，只本人可读），没有就生成。 */
export function loadOrCreateTlsKey(file: string): KeyObject {
  if (!existsSync(file)) {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    writeFileSync(file, privateKey.export({ format: "pem", type: "pkcs8" }).toString(), { mode: 0o600, flag: "wx" });
    chmodSync(file, 0o600);
  }
  return createPrivateKey(readFileSync(file, "utf8"));
}

export function spkiBase64(key: KeyObject): string {
  return publicOf(key).export({ type: "spki", format: "der" }).toString("base64");
}

/** 集群 CA 证书。只有持有 CA 私钥的机器能生成，别的机器从领证口拿来再核对。 */
export function caCertificate(ca: KeyObject): string {
  const spki = publicOf(ca).export({ type: "spki", format: "der" });
  const serial = createHash("sha256").update(spki).digest().subarray(0, 16);
  serial[0] = (serial[0]! & 0x7f) | 0x01;
  return buildCertificate({
    publicKey: publicOf(ca),
    signer: ca,
    subject: CA_NAME,
    issuer: CA_NAME,
    issuerPublicKey: publicOf(ca),
    notBefore: CA_NOT_BEFORE,
    notAfter: CA_NOT_AFTER,
    ca: true,
    serial,
  });
}

/** 拿到的 CA 证书确实是 MOS_NODE_CA 那把私钥自签的。 */
export function checkCaCertificate(pem: string, caPublicKey: string): boolean {
  try {
    const cert = new X509Certificate(pem);
    return cert.ca && spkiBase64(cert.publicKey) === caPublicKey.trim() && cert.verify(cert.publicKey);
  } catch {
    return false;
  }
}

/** 证书里要写的地址：成员表里登记的各个服务地址的主机，加上本机回环。 */
export function memberTlsHosts(member: Pick<Member, "addresses">): string[] {
  const hosts = new Set(["127.0.0.1", "localhost"]);
  for (const addr of Object.values(member.addresses)) {
    if (!addr) continue;
    const cut = addr.lastIndexOf(":");
    hosts.add((cut > 0 ? addr.slice(0, cut) : addr).replace(/^\[|\]$/g, ""));
  }
  return [...hosts].sort();
}

export function issueTlsCertificate(
  ca: KeyObject,
  input: { nodeId: string; tlsKey: string; hosts: string[]; now: number; days: number },
): string {
  const publicKey = createPublicKey({ key: Buffer.from(input.tlsKey, "base64"), format: "der", type: "spki" });
  return buildCertificate({
    publicKey,
    signer: ca,
    subject: input.nodeId,
    issuer: CA_NAME,
    issuerPublicKey: publicOf(ca),
    notBefore: input.now - 5 * 60_000,
    notAfter: input.now + input.days * DAY,
    ca: false,
    altNames: input.hosts,
  });
}

/** 没有、换了密钥、地址变了、过了三分之二有效期、或者不是这把 CA 签的，就要重签。 */
export function tlsNeedsRenewal(pem: string | null, input: { nodeId: string; tlsKey: string; hosts: string[]; caPublicKey: string; now: number }): boolean {
  if (!pem) return true;
  try {
    const cert = new X509Certificate(pem);
    const ca = createPublicKey({ key: Buffer.from(input.caPublicKey, "base64"), format: "der", type: "spki" });
    if (!cert.verify(ca) || spkiBase64(cert.publicKey) !== input.tlsKey) return true;
    if (!cert.subject.split("\n").includes(`CN=${input.nodeId}`)) return true;
    const names = new Set((cert.subjectAltName ?? "").split(",").map((part) => part.trim().replace(/^(DNS|IP Address):/, "")));
    if (input.hosts.some((host) => !names.has(host))) return true;
    const from = Date.parse(cert.validFrom);
    const to = Date.parse(cert.validTo);
    return input.now > from + ((to - from) * 2) / 3;
  } catch {
    return true;
  }
}

export function writePublic(file: string, pem: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, pem);
  renameSync(`${file}.tmp`, file);
}

export function readText(file: string): string | null {
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

/** 记录里的键（系统命名空间）：CA 证书和各节点证书。 */
export const TLS_CA_KEY = "tls/ca";
export function tlsCertKey(id: string): string {
  return `tls/node/${id}`;
}
