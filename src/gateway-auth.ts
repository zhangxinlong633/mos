import { timingSafeEqual } from "node:crypto";

/**
 * 网关令牌。`token` 为空时不校验，方便本机开发。
 * 设了令牌以后，探活仍开放，提交、读文件、改任务和代理都要 Bearer。
 */
export function gatewayAllowed(input: {
  method: string;
  pathname: string;
  authorization: string | null;
  token: string;
}): boolean {
  if (!input.token) return true;
  if (input.method === "OPTIONS") return true;
  if (input.method === "GET" && (input.pathname === "/" || input.pathname === "" || input.pathname === "/health" || input.pathname === "/api/status" || input.pathname === "/metrics")) {
    return true;
  }
  if (input.method === "POST" && (input.pathname === "/api/login" || input.pathname === "/api/logout")) return true;
  return bearerMatches(input.authorization, input.token);
}

function bearerMatches(header: string | null, token: string): boolean {
  const value = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  const got = Buffer.from(value);
  const expect = Buffer.from(token);
  if (got.length === 0 || got.length !== expect.length) return false;
  return timingSafeEqual(got, expect);
}
