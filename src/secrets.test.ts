import { describe, expect, test } from "bun:test";
import { openSeal, redactSecrets, seal } from "./secrets.ts";

describe("密钥", () => {
  const env = { MOS_SECRET_KEY: "cluster-secret" };

  test("加密后能解开，换主密钥解不开", () => {
    const packed = seal(env, "s3cr3t-value");
    expect(packed).not.toContain("s3cr3t-value");
    expect(openSeal(env, packed)).toBe("s3cr3t-value");
    expect(() => openSeal({ MOS_SECRET_KEY: "other" }, packed)).toThrow();
  });

  test("日志里遮掉密钥值", () => {
    expect(redactSecrets("token=s3cr3t-value ok", ["s3cr3t-value"])).toBe("token=*** ok");
  });
});
