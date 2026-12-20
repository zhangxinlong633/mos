import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { enrollHandler, enrollPort, signEnroll, verifyEnroll, type EnrollRequest } from "./enroll.ts";
import { changeMember, decideStatus, readMemberTable, type VersionedStore } from "./membership.ts";
import { checkCaCertificate, spkiBase64, tlsCertKey, TLS_CA_KEY } from "./node-tls.ts";
import { publicKeyOf } from "./node-credential.ts";

class MemoryStore implements VersionedStore {
  data = new Map<string, { body: string; version: string }>();
  private seq = 0;
  async get(key: string) {
    return this.data.get(key) ?? null;
  }
  async putIf(key: string, body: string, expect: string | null) {
    const cur = this.data.get(key);
    if (expect === null ? cur !== undefined : cur?.version !== expect) return false;
    this.seq += 1;
    this.data.set(key, { body, version: `v${this.seq}` });
    return true;
  }
  async scan(prefix: string, maxKeys: number) {
    return [...this.data.keys()].filter((key) => key.startsWith(prefix)).sort().slice(0, maxKeys);
  }
}

const ca = generateKeyPairSync("ed25519").privateKey;
const caPublicKey = publicKeyOf(ca);

function machine(id: string) {
  const nodeKey = generateKeyPairSync("ed25519").privateKey;
  const tlsKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
  const request = (now: number): EnrollRequest => ({
    id,
    publicKey: publicKeyOf(nodeKey),
    tlsKey: spkiBase64(tlsKey),
    join: {
      hostFingerprint: `fp-${id}`,
      hostname: `${id}.lan`,
      addresses: { record: `10.0.0.9:9820`, queue: `10.0.0.9:9750` },
      roles: ["record", "worker"],
      version: "abc",
    },
    at: now,
  });
  return { nodeKey, tlsKey, request };
}

function setup(withCa: boolean) {
  const store = new MemoryStore();
  const texts = new Map<string, string>();
  const handler = enrollHandler({
    store,
    getText: async (key) => texts.get(key) ?? null,
    putText: async (key, body) => void texts.set(key, body),
    ca: withCa ? ca : null,
    caPublicKey,
    days: 30,
  });
  const call = (path: string, init?: RequestInit) => handler(new Request(`http://seed:9829${path}`, init));
  return { store, texts, call };
}

describe("领证口", () => {
  test("端口默认是记录端口加 9，可以单独配", () => {
    expect(enrollPort({})).toBe(9829);
    expect(enrollPort({ RECORD_PORT: "19820" })).toBe(19829);
    expect(enrollPort({ MOS_ENROLL_PORT: "7000" })).toBe(7000);
  });

  test("签名不对、时间差太多、换了公钥都拒绝", () => {
    const m = machine("n9");
    const now = Date.now();
    const signed = signEnroll(m.nodeKey, m.request(now));
    expect(verifyEnroll(signed, now).id).toBe("n9");
    expect(() => verifyEnroll({ ...signed, payload: signed.payload.replace("n9", "n8") }, now)).toThrow("签名不对");
    expect(() => verifyEnroll(signed, now + 10 * 60_000)).toThrow("差太多");
    const other = generateKeyPairSync("ed25519").privateKey;
    expect(() => verifyEnroll({ ...signed, signature: signEnroll(other, m.request(now)).signature }, now)).toThrow("签名不对");
  });

  test("没有 CA 的机器只登记成待批；批准后由持有 CA 的机器签证书", async () => {
    const seed = setup(false);
    const m = machine("n9");
    const res = await seed.call("/join", { method: "POST", body: JSON.stringify(signEnroll(m.nodeKey, m.request(Date.now()))) });
    expect(await res.json()).toEqual({ id: "n9", status: "pending" });
    const table = await readMemberTable(seed.store);
    expect(table.members[0]).toMatchObject({ id: "n9", status: "pending", tlsKey: spkiBase64(m.tlsKey) });
    expect((await seed.call("/cert/n9")).status).toBe(404);
    expect((await seed.call("/ca")).status).toBe(404);
  });

  test("持有 CA 的机器给已在册的成员直接签，证书写上登记的地址", async () => {
    const seed = setup(true);
    const m = machine("n9");
    const body = () => JSON.stringify(signEnroll(m.nodeKey, m.request(Date.now())));
    await seed.call("/join", { method: "POST", body: body() });
    expect(seed.texts.has(tlsCertKey("n9"))).toBe(false);
    await changeMember(seed.store, "n9", (cur) => decideStatus(cur, "n9", "active"));
    const res = await seed.call("/join", { method: "POST", body: body() });
    expect(await res.json()).toEqual({ id: "n9", status: "active" });
    const caPem = await (await seed.call("/ca")).text();
    expect(checkCaCertificate(caPem, caPublicKey)).toBe(true);
    const cert = new X509Certificate(await (await seed.call("/cert/n9")).text());
    expect(spkiBase64(cert.publicKey)).toBe(spkiBase64(m.tlsKey));
    expect(cert.subjectAltName).toContain("IP Address:10.0.0.9");
    expect(seed.texts.get(TLS_CA_KEY)).toBe(caPem);
  });

  test("成员表里已有别的节点公钥时，冒名请求被拒，不改成员表", async () => {
    const seed = setup(true);
    const real = machine("n9");
    await seed.call("/join", { method: "POST", body: JSON.stringify(signEnroll(real.nodeKey, real.request(Date.now()))) });
    const fake = machine("n9");
    const res = await seed.call("/join", { method: "POST", body: JSON.stringify(signEnroll(fake.nodeKey, fake.request(Date.now()))) });
    expect(res.status).toBe(409);
    const table = await readMemberTable(seed.store);
    expect(table.members[0]!.tlsKey).toBe(spkiBase64(real.tlsKey));
  });
});
