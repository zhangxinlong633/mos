import { describe, expect, test } from "bun:test";
import { buildNodeIdentity, fingerprintOf, nodeIdentityKey } from "./node-identity.ts";

describe("节点身份", () => {
  test("包含系统、CPU、能力与心跳", () => {
    const id = buildNodeIdentity({
      nodeId: "local",
      os: "darwin",
      arch: "arm64",
      hostname: "mac-mini",
      capabilities: { wasm: false, gui: ["local", "webrtc"] },
      now: 1_700_000_000_000,
    });
    expect(id.nodeId).toBe("local");
    expect(id.os).toBe("darwin");
    expect(id.arch).toBe("arm64");
    expect(id.capabilities.wasm).toBe(false);
    expect(id.capabilities.gui).toEqual(["local", "webrtc"]);
    expect(id.lastHeartbeat).toBe(1_700_000_000_000);
    expect(id.fingerprint.startsWith("sha256:")).toBe(true);
  });

  test("同输入得到同指纹，输入变了指纹就变", () => {
    const a = buildNodeIdentity({
      nodeId: "local",
      os: "linux",
      arch: "x64",
      hostname: "box",
      capabilities: { wasm: true, gui: [] },
      now: 1,
    });
    const b = buildNodeIdentity({
      nodeId: "local",
      os: "linux",
      arch: "x64",
      hostname: "box",
      capabilities: { wasm: true, gui: [] },
      now: 999,
    });
    expect(a.fingerprint).toBe(b.fingerprint);

    const c = buildNodeIdentity({
      nodeId: "local",
      os: "linux",
      arch: "x64",
      hostname: "box",
      capabilities: { wasm: false, gui: [] },
      now: 1,
    });
    expect(c.fingerprint).not.toBe(a.fingerprint);
  });

  test("身份键按节点编号落进命名空间", () => {
    expect(nodeIdentityKey("node-b")).toBe("node/node-b");
  });

  test("指纹不含心跳时间", () => {
    const base = {
      nodeId: "n1",
      os: "linux",
      arch: "x64",
      hostname: "h",
      capabilities: { wasm: false, gui: [] as string[] },
    };
    expect(fingerprintOf(base)).toBe(fingerprintOf({ ...base }));
  });
});
