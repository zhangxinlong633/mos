import { describe, expect, test } from "bun:test";
import { detectGuiCapability } from "./capability.ts";

describe("detectGuiCapability", () => {
  test("darwin 至少有 local", () => {
    const g = detectGuiCapability("darwin");
    expect(g.local).toBe(true);
    expect(g.rdp).toBe(false);
  });

  test("windows 有 local/webrtc，rdp 未接上", () => {
    const g = detectGuiCapability("win32");
    expect(g.local).toBe(true);
    expect(g.webrtc).toBe(true);
    expect(g.rdp).toBe(false);
  });

  test("darwin 有 local/webrtc，无 vnc/rdp", () => {
    const g = detectGuiCapability("darwin");
    expect(g.webrtc).toBe(true);
    expect(g.vnc).toBe(false);
    expect(g.rdp).toBe(false);
  });
});
