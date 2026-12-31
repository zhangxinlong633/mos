import { describe, expect, test } from "bun:test";
import {
  clearSessionCookieHeader,
  isSecureRequest,
  readSession,
  sessionCookieHeader,
  signSession,
  verifyActiveSession,
  type UserRecord,
} from "./login.ts";

describe("登录会话与主动吊销", () => {
  const env = { MOS_SESSION_SECRET: "test-secret" };

  test("签发的会话能读回用户名与 tokenVersion", () => {
    const token = signSession(env, "alice", 1_000, 5_000, 3);
    const session = readSession(env, token, 2_000);
    expect(session?.name).toBe("alice");
    expect(session?.ver).toBe(3);
  });

  test("过期或被改过的会话无效", () => {
    const token = signSession(env, "alice", 1_000, 5_000);
    expect(readSession(env, token, 7_000)).toBeNull();
    expect(readSession(env, token.slice(0, -2) + "xx", 2_000)).toBeNull();
  });

  test("改密、踢下线或删号后旧版本会话立即失效", async () => {
    const oldToken = signSession(env, "alice", 1_000, 60_000, 1);
    const newToken = signSession(env, "alice", 1_000, 60_000, 2);
    const oldSession = readSession(env, oldToken, 2_000);
    const newSession = readSession(env, newToken, 2_000);

    const userV2: UserRecord = { name: "alice", salt: "s", hash: "h", createdAt: 1, tokenVersion: 2 };
    expect(await verifyActiveSession(env, oldSession, { readUserFn: async () => userV2 })).toBe(false);
    expect(await verifyActiveSession(env, newSession, { readUserFn: async () => userV2 })).toBe(true);
    expect(await verifyActiveSession(env, newSession, { readUserFn: async () => null })).toBe(false);
  });

  test("HTTPS 请求或反向代理转发 HTTPS 时 Cookie 自动带 Secure 与 Max-Age", () => {
    const reqHttp = new Request("http://127.0.0.1/api/login");
    const reqFwd = new Request("http://127.0.0.1/api/login", { headers: { "x-forwarded-proto": "https" } });
    expect(isSecureRequest(reqHttp, "http")).toBe(false);
    expect(isSecureRequest(reqHttp, "https")).toBe(true);
    expect(isSecureRequest(reqFwd, "http")).toBe(true);

    const set = sessionCookieHeader("tok.sig", { secure: true, maxAgeSec: 3600 });
    expect(set).toContain("HttpOnly");
    expect(set).toContain("SameSite=Lax");
    expect(set).toContain("Max-Age=3600");
    expect(set).toContain("; Secure");

    const cleared = clearSessionCookieHeader({ secure: true });
    expect(cleared).toContain("mos_session=;");
    expect(cleared).toContain("Max-Age=0");
    expect(cleared).toContain("; Secure");
  });
});
