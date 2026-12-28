/**
 * 上线前门禁预检：
 * 把分散的安全开关、副本数、时钟偏差、证书剩余天数、存储健康和工人在线状态
 * 汇聚成一份可重复执行的 Blocker / Warn / OK 清单。
 */

export type PreflightLevel = "ok" | "warn" | "blocker";

export type PreflightItem = {
  id: string;
  level: PreflightLevel;
  title: string;
  detail: string;
};

export type PreflightReport = {
  mode: "local" | "prod";
  ready: boolean;
  blockers: number;
  warnings: number;
  items: PreflightItem[];
};

export type PreflightInput = {
  mode: "local" | "prod";
  env: Record<string, string | undefined>;
  recordOk: boolean;
  s3dfsOk: boolean;
  s3dfsLost?: number;
  stardustOk: boolean;
  aliveWorkers: number;
  maxSkewMs?: number;
  memberCount?: number;
  tlsDaysLeft?: number;
  auditBroken?: boolean;
};

export function evaluatePreflight(input: PreflightInput): PreflightReport {
  const items: PreflightItem[] = [];
  const prod = input.mode === "prod";

  function push(id: string, level: PreflightLevel, title: string, detail: string) {
    items.push({ id, level, title, detail });
  }

  // 1. 基础四分部连通性（任何模式都是 Blocker）
  push("kvdb", input.recordOk ? "ok" : "blocker", "分布式 KVDB", input.recordOk ? "探活正常" : "不可达");
  push(
    "s3dfs",
    input.s3dfsOk && (input.s3dfsLost ?? 0) === 0 ? "ok" : "blocker",
    "分布式 FS",
    input.s3dfsOk ? ((input.s3dfsLost ?? 0) === 0 ? "健康且无丢失对象" : `存在 ${input.s3dfsLost} 个丢失对象`) : "未就绪",
  );
  push("stardust", input.stardustOk ? "ok" : "blocker", "分布式任务 API", input.stardustOk ? "探活正常" : "不可达");
  push(
    "workers",
    input.aliveWorkers > 0 ? "ok" : "blocker",
    "在岗工人",
    input.aliveWorkers > 0 ? `${input.aliveWorkers} 台在线` : "无带 Mos 标签的在线工人",
  );

  // 2. 多机与时钟偏差
  if (prod) {
    const members = input.memberCount ?? 0;
    push(
      "members",
      members >= 3 ? "ok" : "blocker",
      "集群成员数",
      members >= 3 ? `${members} 台在册` : `当前 ${members} 台（生产建议至少 3 台以保障多数确认）`,
    );
  }
  if (input.maxSkewMs !== undefined) {
    const absSkew = Math.abs(input.maxSkewMs);
    push(
      "clock-skew",
      absSkew > 5000 ? (prod ? "blocker" : "warn") : "ok",
      "节点时钟偏差",
      `最大偏差 ${Math.round(absSkew)} ms${absSkew > 5000 ? "（超过 5s 阈值）" : ""}`,
    );
  }

  // 3. 安全开关
  const hasToken = Boolean(input.env.STARDUST_TOKEN?.trim());
  push(
    "stardust-token",
    hasToken ? "ok" : prod ? "blocker" : "warn",
    "STARDUST_TOKEN",
    hasToken ? "已配置" : "未配置",
  );

  const nodeAuth = Boolean(input.env.MOS_NODE_CA?.trim());
  push(
    "node-ca",
    nodeAuth ? "ok" : prod ? "blocker" : "warn",
    "节点凭证认证 (MOS_NODE_CA)",
    nodeAuth ? "已开启" : "未开启（任何持有共用令牌的进程均可接入工人）",
  );

  const tlsOn = input.env.MOS_TLS?.trim() === "1";
  push(
    "tls",
    tlsOn ? "ok" : prod ? "blocker" : "warn",
    "传输加密 (MOS_TLS=1)",
    tlsOn ? "已开启双向 TLS" : "明文传输",
  );
  if (tlsOn && input.tlsDaysLeft !== undefined) {
    push(
      "tls-expiry",
      input.tlsDaysLeft <= 3 ? "blocker" : input.tlsDaysLeft <= 10 ? "warn" : "ok",
      "TLS 证书剩余有效期",
      `剩余 ${input.tlsDaysLeft} 天`,
    );
  }

  const authzOn = input.env.MOS_AUTHZ?.trim() === "1";
  push(
    "authz",
    authzOn ? "ok" : prod ? "blocker" : "warn",
    "按命名空间授权 (MOS_AUTHZ=1)",
    authzOn ? "已开启" : "未开启",
  );

  const loginOn = input.env.MOS_LOGIN?.trim() === "1";
  push(
    "login",
    loginOn ? "ok" : prod ? "blocker" : "warn",
    "控制台登录 (MOS_LOGIN=1)",
    loginOn ? "已开启" : "未开启",
  );
  if (loginOn) {
    const sess = input.env.MOS_SESSION_SECRET?.trim() ?? "";
    const tok = input.env.STARDUST_TOKEN?.trim() ?? "";
    const separated = Boolean(sess) && sess !== tok;
    push(
      "session-secret",
      separated ? "ok" : prod ? "blocker" : "warn",
      "独立会话密钥 (MOS_SESSION_SECRET)",
      separated ? "已独立配置" : (sess ? "与 STARDUST_TOKEN 相同，生产应拆分为独立随机密钥" : "未配置（当前回退复用 STARDUST_TOKEN）"),
    );
  }

  const gatewayToken = Boolean(input.env.MOS_GATEWAY_TOKEN?.trim());
  push(
    "gateway-token",
    gatewayToken ? "ok" : prod ? "blocker" : "warn",
    "网关令牌 (MOS_GATEWAY_TOKEN)",
    gatewayToken ? "已配置" : "未配置（网关不校验调用方，请求头 x-mos-caller 可被任意声明）",
  );

  const weakToken = ["local", "changeme", "test"].includes(input.env.STARDUST_TOKEN?.trim() ?? "");
  if (hasToken && weakToken) {
    push("stardust-token-weak", prod ? "blocker" : "warn", "STARDUST_TOKEN 强度", "仍是默认值，生产要换成随机长令牌");
  }

  const cors = input.env.MOS_CORS_ORIGINS?.split(",").map((s) => s.trim());
  if (cors?.includes("*")) {
    push("cors", prod ? "blocker" : "warn", "网关跨域 (MOS_CORS_ORIGINS)", "对任意来源放开");
  }

  if (input.auditBroken) {
    push("audit-chain", "blocker", "审计摘要链", "检测到断链或篡改");
  }

  const blockers = items.filter((i) => i.level === "blocker").length;
  const warnings = items.filter((i) => i.level === "warn").length;
  return { mode: input.mode, ready: blockers === 0, blockers, warnings, items };
}
