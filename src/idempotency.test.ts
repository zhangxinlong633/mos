import { describe, expect, test } from "bun:test";
import { businessIdempotencyKey } from "./idempotency.ts";

describe("businessIdempotencyKey", () => {
  test("显式键优先", () => {
    expect(businessIdempotencyKey({
      program: "copy-file",
      explicit: "run-1",
      inputs: [{ bucket: "files", key: "a.txt" }],
      files: [{ bucket: "files", key: "b.txt" }],
    })).toBe("run-1");
  });

  test("无显式键时由程序与账货引用稳定生成", () => {
    const a = businessIdempotencyKey({
      program: "copy-file",
      inputs: [{ bucket: "files", key: "a.txt" }],
      files: [{ bucket: "files", key: "b.txt" }],
    });
    const b = businessIdempotencyKey({
      program: "copy-file",
      inputs: [{ bucket: "files", key: "a.txt" }],
      files: [{ bucket: "files", key: "b.txt" }],
    });
    const c = businessIdempotencyKey({
      program: "copy-file",
      inputs: [{ bucket: "files", key: "other.txt" }],
      files: [{ bucket: "files", key: "b.txt" }],
    });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a.startsWith("copy-file:")).toBe(true);
  });
});
