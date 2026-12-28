/**
 * 网关的本机页代理与跨域策略。
 *
 * `/proxy/http/<端口>/...` 只为 GUI 任务（VNC、WebRTC 入口页）把本机页转给手机或别的机器看。
 * 它不能变成控制面的跳板：记录、索引、块、S3、任务 API、队列、领证口和网关自己的端口一律拒绝，
 * 低于 1024 的端口也拒绝。配了 `MOS_PROXY_PORTS`（如 `5900-5999,6080`）时只放行列出的端口。
 * 转发不带本机节点证书，免得借网关身份通过双向 TLS。
 */

type Env = Record<string, string | undefined>;

function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** 控制面端口：代理永远不转发到这些口。 */
export function controlPlanePorts(env: Env): Set<number> {
  const record = num(env.RECORD_PORT, 9820);
  return new Set([
    record,
    record + 9, // mos-mesh 领证口
    num(env.S3DFS_API_PORT, 9000),
    num(env.S3DFS_INDEX_PORT, 9800),
    num(env.S3DFS_BLOCK_PORT, 9100),
    num(env.STARDUST_API_PORT, 9740),
    num(env.STARDUST_QUEUE_PORT, 9750),
    num(env.CLIENT_PORT, 9780),
  ]);
}

/** 解析 `5900-5999,6080` 这样的端口清单。写错的段直接报错，不悄悄放宽。 */
export function parsePortList(spec: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const raw of spec.split(",")) {
    const part = raw.trim();
    if (!part) continue;
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) throw new Error(`MOS_PROXY_PORTS 写法不对：${part}`);
    const lo = Number(m[1]);
    const hi = m[2] ? Number(m[2]) : lo;
    if (lo < 1 || hi > 65535 || lo > hi) throw new Error(`MOS_PROXY_PORTS 范围不对：${part}`);
    out.push([lo, hi]);
  }
  return out;
}

export type ProxyDecision = { ok: true; port: number } | { ok: false; status: number; reason: string };

export function proxyTargetAllowed(portText: string, env: Env): ProxyDecision {
  if (!/^\d{1,5}$/.test(portText)) return { ok: false, status: 400, reason: "端口不合法" };
  const port = Number(portText);
  if (port < 1024 || port > 65535) return { ok: false, status: 403, reason: `不代理端口 ${port}` };
  if (controlPlanePorts(env).has(port)) {
    return { ok: false, status: 403, reason: `端口 ${port} 属于控制面，不经网关代理` };
  }
  const spec = env.MOS_PROXY_PORTS?.trim();
  if (spec) {
    let ranges: Array<[number, number]>;
    try {
      ranges = parsePortList(spec);
    } catch (err) {
      return { ok: false, status: 500, reason: err instanceof Error ? err.message : String(err) };
    }
    if (!ranges.some(([lo, hi]) => port >= lo && port <= hi)) {
      return { ok: false, status: 403, reason: `端口 ${port} 不在 MOS_PROXY_PORTS 里` };
    }
  }
  return { ok: true, port };
}

/** 生产相关开关是否打开。打开任一项，跨域就不再默认放开。 */
export function gatewayHardened(env: Env): boolean {
  return Boolean(env.MOS_GATEWAY_TOKEN?.trim()) || env.MOS_LOGIN?.trim() === "1" || env.MOS_AUTHZ?.trim() === "1";
}

/**
 * 决定回给浏览器的 `access-control-allow-origin`。
 * - 配了 `MOS_CORS_ORIGINS`：只回显清单里的来源（`*` 表示全放）。
 * - 没配且网关没加固（本机开发）：`*`，保持原来的行为。
 * - 没配但已加固：不发跨域头。控制台经 Next 同源反代，不需要它。
 */
export function corsOrigin(requestOrigin: string | null, env: Env): string | null {
  const spec = env.MOS_CORS_ORIGINS?.trim();
  if (spec) {
    const list = spec.split(",").map((s) => s.trim()).filter(Boolean);
    if (list.includes("*")) return "*";
    return requestOrigin && list.includes(requestOrigin) ? requestOrigin : null;
  }
  return gatewayHardened(env) ? null : "*";
}

/** 给网关响应补充基础安全头，防 MIME 嗅探、点击劫持与降级。 */
export function applySecurityHeaders(headers: Headers, opts: { secure: boolean }): void {
  if (!headers.has("x-content-type-options")) headers.set("x-content-type-options", "nosniff");
  if (!headers.has("x-frame-options")) headers.set("x-frame-options", "SAMEORIGIN");
  if (!headers.has("referrer-policy")) headers.set("referrer-policy", "no-referrer");
  if (opts.secure && !headers.has("strict-transport-security")) {
    headers.set("strict-transport-security", "max-age=31536000; includeSubDomains");
  }
}
