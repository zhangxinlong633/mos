import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { gatewayProxyDecision } from "../../../src/gateway-proxy-auth";

/**
 * 浏览器不持有网关令牌。Next 在 Node 进程里为同源 API 请求补上 Bearer，
 * 跨站请求在补令牌之前拒绝，避免别的页面借用值班控制台。
 */
export function proxy(req: NextRequest) {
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
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/api/:path*", "/proxy/:path*"],
};
