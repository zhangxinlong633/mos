export type GatewayProxyDecision =
  | { kind: "next" }
  | { kind: "inject"; authorization: string }
  | { kind: "reject"; reason: string };

/**
 * 决定 Web 是否把一个浏览器请求转给网关并在服务端补令牌。
 * 浏览器已经显式带凭据时原样交给网关校验，不额外替调用者授权。
 */
export function gatewayProxyDecision(input: {
  origin: string | null;
  host: string | null;
  fetchSite: string | null;
  authorization: string | null;
  token: string;
}): GatewayProxyDecision {
  if (input.authorization) return { kind: "next" };

  const fetchSite = input.fetchSite?.trim().toLowerCase() ?? "";
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return { kind: "reject", reason: "拒绝跨站访问" };
  }

  if (input.origin) {
    let originHost = "";
    try {
      const origin = new URL(input.origin);
      if (origin.protocol !== "http:" && origin.protocol !== "https:") throw new Error("unsupported origin");
      originHost = origin.host;
    } catch {
      return { kind: "reject", reason: "Origin 不合法" };
    }
    if (!input.host || originHost.toLowerCase() !== input.host.toLowerCase()) {
      return { kind: "reject", reason: "拒绝跨站访问" };
    }
  }

  const token = input.token.trim();
  return token ? { kind: "inject", authorization: `Bearer ${token}` } : { kind: "next" };
}
