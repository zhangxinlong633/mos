import { describe, expect, test } from "bun:test";
import { readSession, signSession } from "./login.ts";

describe("登录会话", () => {
  const env = { MOS_SESSION_SECRET: "test-secret" };

  test("签发的会话能读回用户名", () => {
    const token = signSession(env, "alice", 1_000, 5_000);
    expect(readSession(env, token, 2_000)?.name).toBe("alice");
  });

  test("过期或被改过的会话无效", () => {
    const token = signSession(env, "alice", 1_000, 5_000);
    expect(readSession(env, token, 7_000)).toBeNull();
    expect(readSession(env, token.slice(0, -2) + "xx", 2_000)).toBeNull();
  });
});
