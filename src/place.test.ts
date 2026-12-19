import { describe, expect, test } from "bun:test";
import { explain, fits, hostArch, type Node, type Program } from "./place.ts";

const base: Node = { id: "local", os: "darwin", arch: "arm64", wasm: false, gui: { local: true, vnc: false, rdp: false, webrtc: false } };

test("宿主 CPU 使用程序清单的架构名", () => {
  expect(hostArch("x64")).toBe("amd64");
  expect(hostArch("ia32")).toBe("386");
  expect(hostArch("arm64")).toBe("arm64");
});

describe("gui 领取", () => {
  test("要 desktop 时节点无 gui 能力则不合", () => {
    const program: Program = { name: "g", os: "any", command: ["true"], ui: "desktop" };
    const node: Node = { ...base, gui: { local: false, vnc: false, rdp: false, webrtc: false } };
    expect(fits(program, node)).toBe(false);
  });

  test("要 desktop 且只要 local 时本机会话节点合", () => {
    const program: Program = { name: "g", os: "any", command: ["true"], ui: "desktop", uiTransport: "local" };
    expect(fits(program, base)).toBe(true);
  });

  test("要 webrtc 而节点只有 local 则不合", () => {
    const program: Program = { name: "g", os: "any", command: ["true"], ui: "desktop", uiTransport: "webrtc" };
    expect(fits(program, base)).toBe(false);
  });

  test("节点声明 webrtc 时可领 webrtc", () => {
    const program: Program = { name: "g", os: "any", command: ["true"], ui: "desktop", uiTransport: "webrtc" };
    const node: Node = { ...base, gui: { local: true, vnc: false, rdp: false, webrtc: true } };
    expect(fits(program, node)).toBe(true);
  });

  test("说明里写出缺 GUI", () => {
    const program: Program = { name: "g", os: "any", command: ["true"], ui: "desktop", uiTransport: "rdp" };
    const msg = explain(program, [base]);
    expect(msg).toContain("GUI");
    expect(msg).toContain("rdp");
  });
});
