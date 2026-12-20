import { describe, expect, test } from "bun:test";
import { localNames, objectUrl, remoteFileEnv } from "./work-files.ts";

describe("objectUrl", () => {
  test("拼出带桶和键的 URL", () => {
    expect(objectUrl("http://127.0.0.1:9000", { bucket: "files", key: "a.txt" }))
      .toBe("http://127.0.0.1:9000/files/a.txt");
  });

  test("逐段编码键，但保留目录分隔符", () => {
    expect(objectUrl("http://127.0.0.1:9000", { bucket: "files", key: "a/空格?#.txt" }))
      .toBe("http://127.0.0.1:9000/files/a/%E7%A9%BA%E6%A0%BC%3F%23.txt");
  });

  test("点路径段是对象键的一部分，不能被 URL 归一化", () => {
    expect(objectUrl("http://127.0.0.1:9000", { bucket: "files", key: "a/../版本" }))
      .toBe("http://127.0.0.1:9000/files/a/%2E%2E/%E7%89%88%E6%9C%AC");
    expect(objectUrl("http://127.0.0.1:9000", { bucket: "files", key: "./a" }))
      .toBe("http://127.0.0.1:9000/files/%2E/a");
  });
});

describe("remoteFileEnv", () => {
  test("写入命名空间与输入输出 URL", () => {
    const env = remoteFileEnv({
      apiBase: "http://127.0.0.1:9000/",
      namespace: "mos",
      inputs: [{ bucket: "files", key: "in.txt" }],
      files: [{ bucket: "files", key: "out.txt" }],
    });
    expect(env.MOS_NAMESPACE).toBe("mos");
    expect(env.MOS_S3).toBe("http://127.0.0.1:9000");
    expect(env.MOS_INPUT_0).toBe("http://127.0.0.1:9000/files/in.txt");
    expect(env.MOS_OUTPUT_0).toBe("http://127.0.0.1:9000/files/out.txt");
  });

  test("有 S3 密钥时输入输出用预签名 URL", () => {
    const env = remoteFileEnv({
      apiBase: "http://127.0.0.1:9000",
      namespace: "mos",
      inputs: [{ bucket: "files", key: "in.txt" }],
      files: [{ bucket: "files", key: "out.txt" }],
      credentials: { accessKey: "k", secretKey: "s", region: "us-east-1" },
      now: new Date("2026-12-15T12:00:00Z"),
    });
    expect(env.MOS_INPUT_0).toContain("X-Amz-Signature=");
    expect(env.MOS_OUTPUT_0).toContain("X-Amz-Signature=");
    expect(env.MOS_INPUT_0).toContain("X-Amz-SignedHeaders=host%3Bx-s3dfs-namespace");
  });
});

describe("localNames", () => {
  test("按序号生成输入输出文件名", () => {
    expect(localNames(2, 1)).toEqual({
      inputs: ["in-0", "in-1"],
      outputs: ["out-0"],
    });
  });
});
