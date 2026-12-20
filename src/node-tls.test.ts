import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  caCertificate,
  checkCaCertificate,
  issueTlsCertificate,
  loadOrCreateTlsKey,
  memberTlsHosts,
  spkiBase64,
  tlsNeedsRenewal,
} from "./node-tls.ts";

const ca = generateKeyPairSync("ed25519").privateKey;
const caPublic = spkiBase64(ca);
const DAY = 86_400_000;

describe("节点 TLS 证书", () => {
  test("CA 证书由 CA 私钥确定，别人能用 MOS_NODE_CA 核对", () => {
    const pem = caCertificate(ca);
    expect(caCertificate(ca)).toBe(pem);
    expect(checkCaCertificate(pem, caPublic)).toBe(true);
    const other = generateKeyPairSync("ed25519").privateKey;
    expect(checkCaCertificate(caCertificate(other), caPublic)).toBe(false);
    expect(checkCaCertificate("garbage", caPublic)).toBe(false);
  });

  test("证书写上成员登记的地址；换密钥、加地址、快过期、换 CA 都要重签", () => {
    const dir = mkdtempSync(join(tmpdir(), "tls-"));
    const key = loadOrCreateTlsKey(join(dir, "tls.key"));
    const tlsKey = spkiBase64(key);
    const hosts = memberTlsHosts({ addresses: { record: "10.0.0.5:9820", queue: "10.0.0.5:9750" } });
    expect(hosts).toEqual(["10.0.0.5", "127.0.0.1", "localhost"]);
    const now = Date.now();
    const pem = issueTlsCertificate(ca, { nodeId: "n1", tlsKey, hosts, now, days: 30 });
    const base = { nodeId: "n1", tlsKey, hosts, caPublicKey: caPublic, now };
    expect(tlsNeedsRenewal(pem, base)).toBe(false);
    expect(tlsNeedsRenewal(null, base)).toBe(true);
    expect(tlsNeedsRenewal(pem, { ...base, nodeId: "n2" })).toBe(true);
    expect(tlsNeedsRenewal(pem, { ...base, hosts: [...hosts, "10.0.0.6"] })).toBe(true);
    expect(tlsNeedsRenewal(pem, { ...base, now: now + 21 * DAY })).toBe(true);
    const otherKey = spkiBase64(generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey);
    expect(tlsNeedsRenewal(pem, { ...base, tlsKey: otherKey })).toBe(true);
    const otherCa = spkiBase64(generateKeyPairSync("ed25519").privateKey);
    expect(tlsNeedsRenewal(pem, { ...base, caPublicKey: otherCa })).toBe(true);
  });

  test("签出的证书能做双向 TLS，别的 CA 签的不行", async () => {
    const now = Date.now();
    const leaf = (signer = ca) => {
      const k = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
      return {
        key: k.export({ type: "pkcs8", format: "pem" }).toString(),
        cert: issueTlsCertificate(signer, { nodeId: "x", tlsKey: spkiBase64(k), hosts: ["127.0.0.1"], now, days: 1 }),
      };
    };
    const caPem = caCertificate(ca);
    const server = leaf();
    const srv = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      tls: { ...server, ca: caPem, requestCert: true, rejectUnauthorized: true },
      fetch: () => new Response("ok"),
    });
    const url = `https://127.0.0.1:${srv.port}/`;
    const res = await fetch(url, { tls: { ...leaf(), ca: caPem } } as RequestInit);
    expect(await res.text()).toBe("ok");
    const evil = leaf(generateKeyPairSync("ed25519").privateKey);
    await expect(fetch(url, { tls: { ...evil, ca: caPem } } as RequestInit)).rejects.toThrow();
    await expect(fetch(url, { tls: { ca: caPem } } as RequestInit)).rejects.toThrow();
    srv.stop(true);
  });
});
