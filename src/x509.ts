/**
 * 最小的 X.509 证书编码：集群 CA 是 Ed25519 并自签根证书，节点叶子证书的公钥是 P-256。
 * 只覆盖 mTLS 需要的字段（基本约束、密钥用途、扩展用途、主体备用名），不做通用解析。
 */
import { createHash, createPublicKey, randomBytes, sign, type KeyObject } from "node:crypto";
import { isIP } from "node:net";

const ED25519 = [1, 3, 101, 112];
const OID = {
  commonName: [2, 5, 4, 3],
  basicConstraints: [2, 5, 29, 19],
  keyUsage: [2, 5, 29, 15],
  extKeyUsage: [2, 5, 29, 37],
  subjectAltName: [2, 5, 29, 17],
  subjectKeyId: [2, 5, 29, 14],
  authorityKeyId: [2, 5, 29, 35],
  serverAuth: [1, 3, 6, 1, 5, 5, 7, 3, 1],
  clientAuth: [1, 3, 6, 1, 5, 5, 7, 3, 2],
};

function len(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
}

const seq = (...parts: Buffer[]) => tlv(0x30, ...parts);
const set = (...parts: Buffer[]) => tlv(0x31, ...parts);
const octets = (b: Buffer) => tlv(0x04, b);
const bits = (b: Buffer) => tlv(0x03, Buffer.from([0]), b);
const bool = (v: boolean) => tlv(0x01, Buffer.from([v ? 0xff : 0]));
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, "utf8"));
const explicit = (n: number, inner: Buffer) => tlv(0xa0 + n, inner);

function oid(parts: number[]): Buffer {
  const out = [40 * parts[0]! + parts[1]!];
  for (const part of parts.slice(2)) {
    const chunk: number[] = [];
    let v = part;
    do {
      chunk.unshift(v & 0x7f);
      v = Math.floor(v / 128);
    } while (v > 0);
    for (let i = 0; i < chunk.length - 1; i += 1) chunk[i]! |= 0x80;
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

function integer(b: Buffer): Buffer {
  let body = b;
  while (body.length > 1 && body[0] === 0 && body[1]! < 0x80) body = body.subarray(1);
  if (body[0]! >= 0x80) body = Buffer.concat([Buffer.from([0]), body]);
  return tlv(0x02, body);
}

function time(ms: number): Buffer {
  const iso = new Date(ms).toISOString();
  const compact = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
  const year = new Date(ms).getUTCFullYear();
  // 2050 年以前用 UTCTime，之后用 GeneralizedTime（RFC 5280）。
  return year < 2050 ? tlv(0x17, Buffer.from(compact.slice(2))) : tlv(0x18, Buffer.from(compact));
}

const name = (cn: string) => seq(set(seq(oid(OID.commonName), utf8(cn))));
const algorithm = seq(oid(ED25519));

function extension(id: number[], critical: boolean, value: Buffer): Buffer {
  return seq(oid(id), ...(critical ? [bool(true)] : []), octets(value));
}

function keyId(spki: Buffer): Buffer {
  return createHash("sha1").update(spki).digest();
}

function altNames(names: string[]): Buffer {
  return seq(
    ...names.map((n) => {
      if (isIP(n) === 4) return tlv(0x87, Buffer.from(n.split(".").map(Number)));
      if (isIP(n) === 6) return tlv(0x87, ipv6Bytes(n));
      return tlv(0x82, Buffer.from(n, "ascii"));
    }),
  );
}

function ipv6Bytes(addr: string): Buffer {
  const [head, tail = ""] = addr.split("::");
  const a = head ? head.split(":") : [];
  const b = tail ? tail.split(":") : [];
  const groups = addr.includes("::") ? [...a, ...Array(8 - a.length - b.length).fill("0"), ...b] : a;
  return Buffer.from(groups.flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 0xff]));
}

export type CertInput = {
  /** 证书里的公钥。 */
  publicKey: KeyObject;
  /** 签名用的私钥：根证书是自己，叶子证书是 CA。 */
  signer: KeyObject;
  subject: string;
  issuer: string;
  issuerPublicKey: KeyObject;
  notBefore: number;
  notAfter: number;
  ca: boolean;
  /** 叶子证书的主机名和 IP。 */
  altNames?: string[];
  /** 不给就随机。CA 证书用固定序列号，同一把 CA 私钥每次生成的证书逐字节相同。 */
  serial?: Buffer;
};

export function buildCertificate(input: CertInput): string {
  const spki = input.publicKey.export({ type: "spki", format: "der" });
  const issuerSpki = input.issuerPublicKey.export({ type: "spki", format: "der" });
  const exts = [
    extension(OID.basicConstraints, true, input.ca ? seq(bool(true)) : seq()),
    // digitalSignature(0)；CA 另加 keyCertSign(5)、cRLSign(6)。
    extension(OID.keyUsage, true, input.ca ? tlv(0x03, Buffer.from([1, 0x86])) : tlv(0x03, Buffer.from([7, 0x80]))),
    extension(OID.subjectKeyId, false, octets(keyId(spki))),
    extension(OID.authorityKeyId, false, seq(tlv(0x80, keyId(issuerSpki)))),
  ];
  if (!input.ca) {
    exts.push(extension(OID.extKeyUsage, false, seq(oid(OID.serverAuth), oid(OID.clientAuth))));
    if (input.altNames?.length) exts.push(extension(OID.subjectAltName, false, altNames(input.altNames)));
  }
  const tbs = seq(
    explicit(0, integer(Buffer.from([2]))),
    integer(input.serial ?? Buffer.concat([Buffer.from([0x01]), randomBytes(15)])),
    algorithm,
    name(input.issuer),
    seq(time(input.notBefore), time(input.notAfter)),
    name(input.subject),
    spki,
    explicit(3, seq(...exts)),
  );
  const cert = seq(tbs, algorithm, bits(sign(null, tbs, input.signer)));
  const b64 = cert.toString("base64").replace(/(.{64})/g, "$1\n").trimEnd();
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
}

export function publicOf(key: KeyObject): KeyObject {
  return key.type === "private" ? createPublicKey(key) : key;
}
