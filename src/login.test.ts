import { describe, expect, test } from "bun:test";
import { clearSessionCookieHeader, isSecureRequest, readSession, sessionCookieHeader, signSession } from "./login.ts";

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
