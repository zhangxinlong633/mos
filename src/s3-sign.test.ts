import { describe, expect, test } from "bun:test";
import { presignS3Url, s3Credentials, signS3Request } from "./s3-sign.ts";

const credentials = { accessKey: "test-key", secretKey: "test-secret", region: "us-east-1" };
const now = new Date("2026-12-15T12:00:00Z");

describe("s3Credentials", () => {
  test("没有密钥时返回 null", () => {
    expect(s3Credentials({})).toBeNull();
  });

  test("只有一半密钥时拒绝", () => {
    expect(() => s3Credentials({ S3DFS_ACCESS_KEY: "k" })).toThrow("同时设置");
  });
});

describe("signS3Request", () => {
  test("签名头带日期、payload hash 和 Authorization", () => {
    const headers = signS3Request({
      method: "GET",
      url: new URL("https://10.0.181.190:9000/files/a%20b.txt"),
      credentials,
      now,
    });
    expect(headers["x-amz-date"]).toBe("20261215T120000Z");
    expect(headers["x-amz-content-sha256"]).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=test-key\/20261215\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
  });

  test("PUT 的 payload hash 跟着正文变", () => {
    const headers = signS3Request({
      method: "PUT",
      url: new URL("http://127.0.0.1:9000/files/a.txt"),
      credentials,
      body: "cargo",
      now,
    });
    expect(headers["x-amz-content-sha256"]).not.toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});

describe("presignS3Url", () => {
  test("查询串带预签名参数", () => {
    const signed = presignS3Url({
      method: "GET",
      url: new URL("http://10.0.181.190:9000/files/a.txt"),
      credentials,
      now,
      expiresSec: 3600,
    });
    const url = new URL(signed);
    expect(url.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(url.searchParams.get("X-Amz-Date")).toBe("20261215T120000Z");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("3600");
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
  });

  test("换一个对象键，签名就对不上", () => {
    const signed = presignS3Url({
      method: "PUT",
      url: new URL("http://127.0.0.1:9000/files/out.txt"),
      credentials,
      now,
      headers: { "x-s3dfs-namespace": "mos" },
    });
    const other = new URL(signed);
    other.pathname = "/files/secret.txt";
    expect(other.searchParams.get("X-Amz-Signature")).toBe(new URL(signed).searchParams.get("X-Amz-Signature"));
    expect(new URL(signed).pathname).toBe("/files/out.txt");
    const resigned = presignS3Url({
      method: "PUT",
      url: new URL("http://127.0.0.1:9000/files/secret.txt"),
      credentials,
      now,
      headers: { "x-s3dfs-namespace": "mos" },
    });
    expect(new URL(resigned).searchParams.get("X-Amz-Signature")).not.toBe(new URL(signed).searchParams.get("X-Amz-Signature"));
  });
});
