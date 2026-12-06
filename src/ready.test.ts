import { describe, expect, test } from "bun:test";
import { s3dfsReadyMessage, isS3dfsHealthy } from "./ready.ts";

describe("isS3dfsHealthy", () => {
  test("ok 为 true 才算健康", () => {
    expect(isS3dfsHealthy({ ok: true })).toBe(true);
    expect(isS3dfsHealthy({ ok: false })).toBe(false);
    expect(isS3dfsHealthy(null)).toBe(false);
    expect(isS3dfsHealthy({})).toBe(false);
  });
});

describe("s3dfsReadyMessage", () => {
  test("未就绪时说明文件业务", () => {
    expect(s3dfsReadyMessage(false)).toContain("分布式FS");
    expect(s3dfsReadyMessage(false)).toContain("未就绪");
  });
});
