import { describe, expect, test } from "bun:test";
import { explain, fits, hostArch, needOf, select, type Node, type Program } from "./place.ts";

const base: Node = { id: "local", os: "darwin", arch: "arm64", wasm: false, gui: { local: true, vnc: false, rdp: false, webrtc: false } };

test("宿主 CPU 使用程序清单的架构名", () => {
  expect(hostArch("x64")).toBe("amd64");
  expect(hostArch("ia32")).toBe("386");
  expect(hostArch("arm64")).toBe("arm64");
});

describe("按程序标记派发", () => {
  const linuxNode: Node = { id: "linux-1", os: "linux", arch: "amd64", wasm: false };

  test("没写系统时按 Linux，没写 CPU 时不限架构", () => {
    const program: Program = { name: "echo", command: ["echo"] };
    expect(needOf(program)).toEqual({ os: "linux", arch: "any" });
    expect(fits(program, linuxNode)).toBe(true);
  });

  test("写成空字符串也沿用默认标记", () => {
    const program: Program = { name: "echo", os: "", arch: "", command: ["echo"] };
    expect(needOf(program)).toEqual({ os: "linux", arch: "any" });
    expect(fits(program, linuxNode)).toBe(true);
  });

  test("明确的系统与 CPU 只匹配对应节点", () => {
    const program: Program = { name: "darwin-arm", os: "darwin", arch: "arm64" };
    expect(fits(program, linuxNode)).toBe(false);
    expect(fits(program, { ...linuxNode, os: "darwin", arch: "arm64" })).toBe(true);
  });

  test("Wasm 程序不会落到未开启 Wasm 的节点", () => {
    const program: Program = { name: "guest", os: "any", arch: "any", runtime: "wasm" };
    expect(fits(program, { ...linuxNode, os: "any", arch: "any" })).toBe(false);
    expect(fits(program, { ...linuxNode, os: "any", arch: "any", wasm: true })).toBe(true);
  });

  test("从全部节点里选第一个符合条件的，不拿第一个节点硬跑", () => {
    const nodes: Node[] = [linuxNode, { id: "darwin-1", os: "darwin", arch: "arm64", wasm: false }];
    const program: Program = { name: "darwin-arm", os: "darwin", arch: "arm64" };
    expect(select(program, nodes)?.id).toBe("darwin-1");
  });

  test("没有合适节点时说明需求和现有节点", () => {
    const program: Program = { name: "darwin-arm", os: "darwin", arch: "arm64" };
    const msg = explain(program, [linuxNode]);
    expect(msg).toContain("darwin/arm64");
    expect(msg).toContain("linux-1 linux/amd64");
  });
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
