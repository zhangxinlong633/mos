import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * 浏览器不持有网关令牌。Web 进程若配置了 MOS_GATEWAY_TOKEN，
 * 在转发 /api 与 /proxy 时补上 Bearer，网关才能在生产打开校验。
 */
export function middleware(req: NextRequest) {
  const token = process.env.MOS_GATEWAY_TOKEN?.trim() ?? "";
  if (!token) return NextResponse.next();
  const headers = new Headers(req.headers);
  if (!headers.get("authorization")) headers.set("authorization", `Bearer ${token}`);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/api/:path*", "/proxy/:path*"],
};
