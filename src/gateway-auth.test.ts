import { describe, expect, test } from "bun:test";
import { gatewayAllowed } from "./gateway-auth.ts";

describe("网关令牌", () => {
  test("没设令牌时提交也放行", () => {
    expect(gatewayAllowed({
      method: "POST",
      pathname: "/api/submit",
      authorization: null,
      token: "",
    })).toBe(true);
  });

  test("设了令牌后，探活开放，提交和读文件要 Bearer", () => {
    const token = "prod-token";
    expect(gatewayAllowed({ method: "GET", pathname: "/health", authorization: null, token })).toBe(true);
    expect(gatewayAllowed({ method: "GET", pathname: "/api/status", authorization: null, token })).toBe(true);
    expect(gatewayAllowed({ method: "POST", pathname: "/api/login", authorization: null, token })).toBe(true);
    expect(gatewayAllowed({ method: "POST", pathname: "/api/logout", authorization: null, token })).toBe(true);
    expect(gatewayAllowed({ method: "POST", pathname: "/api/submit", authorization: null, token })).toBe(false);
    expect(gatewayAllowed({ method: "GET", pathname: "/api/tasks", authorization: null, token })).toBe(false);
    expect(gatewayAllowed({ method: "GET", pathname: "/api/files/raw", authorization: "Bearer wrong-token", token })).toBe(false);
    expect(gatewayAllowed({ method: "POST", pathname: "/api/submit", authorization: "Bearer prod-token", token })).toBe(true);
    expect(gatewayAllowed({ method: "POST", pathname: "/api/neo/chat", authorization: "Bearer prod-token", token })).toBe(true);
  });
});
