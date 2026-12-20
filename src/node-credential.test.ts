import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeAuth, publicKeyFromBase64 } from "../deps/stardust/packages/core/src/coord/node-auth.ts";
import { MemoryObjectStore } from "../deps/stardust/packages/core/src/s3/store.ts";
import {
  caKeyFile,
  issueNodeCredential,
  loadCa,
  loadOrCreateKey,
  needsRenewal,
  nodeAuthEnabled,
  publicKeyOf,
} from "./node-credential.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tmp(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "mos-cred-"));
  dirs.push(dir);
  return dir;
}

describe("节点凭证", () => {
  test("生成的密钥只本人可读，重复读取是同一把", () => {
    const file = path.join(tmp(), "node", "node.key");
    const first = loadOrCreateKey(file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(publicKeyOf(loadOrCreateKey(file))).toBe(publicKeyOf(first));
  });

  test("Mos 签发的凭证 stardust 认，换了节点公钥就该重签", async () => {
    const root = tmp();
    const ca = loadOrCreateKey(caKeyFile(root, {}));
    const env = { MOS_NODE_CA: publicKeyOf(ca) };
    expect(nodeAuthEnabled(env)).toBe(true);
    expect(nodeAuthEnabled({})).toBe(false);

    const node = loadOrCreateKey(path.join(root, "node.key"));
    const now = Date.now();
    const cred = issueNodeCredential(loadCa(root, env)!, { nodeId: "n1", publicKey: publicKeyOf(node), now, days: 30 });

    const objects = new MemoryObjectStore();
    await objects.ensureBucket("stardust");
    const auth = new NodeAuth(objects, "stardust", publicKeyFromBase64(env.MOS_NODE_CA));
    expect(await auth.checkCredential(cred, "n1")).toEqual({ ok: true, nodeId: "n1" });

    expect(needsRenewal(cred, publicKeyOf(node), now)).toBe(false);
    expect(needsRenewal(cred, publicKeyOf(node), now + 25 * 86_400_000)).toBe(true);
    expect(needsRenewal(cred, "other-key", now)).toBe(true);
    expect(needsRenewal(null, publicKeyOf(node), now)).toBe(true);
  });

  test("CA 私钥和 MOS_NODE_CA 不配对时拒绝签发，没有私钥时返回 null", () => {
    const root = tmp();
    expect(loadCa(root, { MOS_NODE_CA: "x" })).toBeNull();
    loadOrCreateKey(caKeyFile(root, {}));
    const other = publicKeyOf(loadOrCreateKey(path.join(root, "other.key")));
    expect(() => loadCa(root, { MOS_NODE_CA: other })).toThrow("不是一对");
  });
});
