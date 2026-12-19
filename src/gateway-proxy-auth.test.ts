import { describe, expect, test } from "bun:test";
import { gatewayProxyDecision } from "./gateway-proxy-auth.ts";

const base = {
  origin: "http://127.0.0.1:3000",
  host: "127.0.0.1:3000",
  fetchSite: "same-origin",
  authorization: null,
  token: "gateway-secret",
};

describe("网关代理鉴权", () => {
  test("同源浏览请求由 Web 在服务端补令牌", () => {
    expect(gatewayProxyDecision(base)).toEqual({ kind: "inject", authorization: "Bearer gateway-secret" });
  });

  test("没有令牌配置时保持本机开发模式", () => {
    expect(gatewayProxyDecision({ ...base, token: "" })).toEqual({ kind: "next" });
  });

  test("显式凭据不补令牌，交给网关决定是否接受", () => {
    expect(gatewayProxyDecision({ ...base, authorization: "Bearer caller-token" })).toEqual({ kind: "next" });
  });

  test("跨站页面不能借助浏览器自动获得服务令牌", () => {
    expect(gatewayProxyDecision({ ...base, origin: "https://attacker.example", fetchSite: "cross-site" }))
      .toEqual({ kind: "reject", reason: "拒绝跨站访问" });
    expect(gatewayProxyDecision({ ...base, origin: null, fetchSite: "same-site" }))
      .toEqual({ kind: "reject", reason: "拒绝跨站访问" });
  });

  test("旧浏览器只有 Origin 时仍按主机核对", () => {
    expect(gatewayProxyDecision({ ...base, origin: "https://attacker.example", fetchSite: null }))
      .toEqual({ kind: "reject", reason: "拒绝跨站访问" });
    expect(gatewayProxyDecision({ ...base, origin: "null", fetchSite: null }))
      .toEqual({ kind: "reject", reason: "Origin 不合法" });
  });
});
