import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { gatewayProxyDecision } from "../../../src/gateway-proxy-auth";

function runtimeGatewayOrigin(): string {
  const configured = process.env.GATEWAY_ORIGIN?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  const scheme = process.env.MOS_TLS?.trim() === "1" ? "https" : "http";
  const port = process.env.CLIENT_PORT?.trim() || "9780";
  return `${scheme}://127.0.0.1:${port}`;
}

/**
 * 浏览器不持有网关令牌。Next 在 Node 进程里为同源 API 请求补上 Bearer，
 * 跨站请求在补令牌之前拒绝，并在运行时动态转发到 GATEWAY_ORIGIN（不再依赖构建期固化）。
 */
export function proxy(req: NextRequest) {
  const isExternalApi = req.nextUrl.pathname.startsWith("/v1/") || req.nextUrl.pathname.startsWith("/svc/");
  const auth = req.headers.get("authorization") ?? "";
  // 外部调用方携带 mos_sk_... 密钥访问 /v1/* 或通用业务路由 /svc/* 时，直接透传给 Mos Gateway 鉴权
  if (isExternalApi && /^Bearer\s+mos_sk_/i.test(auth.trim())) {
    const dest = new URL(`${req.nextUrl.pathname}${req.nextUrl.search}`, runtimeGatewayOrigin());
    return NextResponse.rewrite(dest, { request: { headers: new Headers(req.headers) } });
  }

  const decision = gatewayProxyDecision({
    origin: req.headers.get("origin"),
    host: req.headers.get("host") ?? req.nextUrl.host,
    fetchSite: req.headers.get("sec-fetch-site"),
    authorization: req.headers.get("authorization"),
    token: process.env.MOS_GATEWAY_TOKEN?.trim() ?? "",
  });
  if (decision.kind === "reject") {
    return NextResponse.json({ error: decision.reason }, { status: 403, headers: { "cache-control": "no-store" } });
  }

  const headers = new Headers(req.headers);
  if (decision.kind === "inject") headers.set("authorization", decision.authorization);
  const dest = new URL(`${req.nextUrl.pathname}${req.nextUrl.search}`, runtimeGatewayOrigin());
  return NextResponse.rewrite(dest, { request: { headers } });
}

export const config = {
  matcher: ["/api/:path*", "/proxy/:path*", "/v1/:path*", "/svc/:path*"],
};
