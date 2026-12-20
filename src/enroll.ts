/**
 * 领证口：开了传输加密以后，新机器还没有证书，连不上记录服务，没法自己登记。
 * 已在集群里的机器（mos-mesh）开一个明文口替它登记成待批，并把公开的证书交给它：
 *   GET  /ca          集群 CA 证书
 *   POST /join        新机器用节点私钥签过的登记请求，写进成员表
 *   GET  /cert/<编号>  这台机器的 TLS 证书，还没签时 404
 * 这个口上只有公开数据：证书、CA 证书。请求要用节点私钥签名，成员表里已有的公钥不能被换掉。
 */
import { createHash, createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import { changeMember, decideJoin, decideStatus, MemberConflictError, type JoinInput, type Member, type VersionedStore } from "./membership.ts";
import { issueTlsCertificate, memberTlsHosts, tlsCertKey, tlsNeedsRenewal, TLS_CA_KEY, caCertificate } from "./node-tls.ts";

type Env = Record<string, string | undefined>;

/** 记录端口加 9（默认 9829）；种子写成 主机:记录端口，领证口按同样的规则推。 */
export function enrollPort(env: Env, recordPort = env.RECORD_PORT || "9820"): number {
  const configured = Number(env.MOS_ENROLL_PORT);
  if (Number.isInteger(configured) && configured > 0 && configured < 65536) return configured;
  return Number(recordPort) + 9;
}

export type EnrollRequest = {
  id: string;
  publicKey: string;
  tlsKey: string;
  join: Omit<JoinInput, "id" | "publicKey" | "tlsKey" | "approved" | "now">;
  at: number;
};

export type SignedEnroll = { payload: string; signature: string; token?: string };

const SKEW_MS = 5 * 60_000;
const MAX_BODY = 64 * 1024;

export function signEnroll(nodeKey: KeyObject, request: EnrollRequest): SignedEnroll {
  const payload = JSON.stringify(request);
  return { payload, signature: sign(null, Buffer.from(payload), nodeKey).toString("base64") };
}

/** 核对签名和时间，返回请求内容；不对就抛错。 */
export function verifyEnroll(body: SignedEnroll, now: number): EnrollRequest {
  if (typeof body?.payload !== "string" || typeof body.signature !== "string") throw new Error("请求要有 payload 和 signature。");
  const request = JSON.parse(body.payload) as EnrollRequest;
  if (!request || typeof request.id !== "string" || typeof request.publicKey !== "string" || typeof request.tlsKey !== "string") {
    throw new Error("请求里缺编号、节点公钥或 TLS 公钥。");
  }
  const key = createPublicKey({ key: Buffer.from(request.publicKey, "base64"), format: "der", type: "spki" });
  if (key.asymmetricKeyType !== "ed25519") throw new Error("节点公钥要是 Ed25519。");
  if (!verify(null, Buffer.from(body.payload), key, Buffer.from(body.signature, "base64"))) throw new Error("签名不对。");
  if (!Number.isFinite(request.at) || Math.abs(now - request.at) > SKEW_MS) throw new Error("请求时间和这台机器差太多（超过 5 分钟）。");
  const tls = createPublicKey({ key: Buffer.from(request.tlsKey, "base64"), format: "der", type: "spki" });
  if (tls.asymmetricKeyType !== "ec") throw new Error("TLS 公钥要是 P-256。");
  return request;
}

/** 替新机器登记：总是待批；成员表里已经登记了别的节点公钥时拒绝，免得别人冒名换掉。 */
export function decideEnroll(current: Member | null, request: EnrollRequest, now: number): Omit<Member, "rev" | "updatedAt"> | null {
  if (current && current.status !== "retired" && current.publicKey && current.publicKey !== request.publicKey) {
    throw new MemberConflictError(current);
  }
  return decideJoin(current, { ...request.join, id: request.id, publicKey: request.publicKey, tlsKey: request.tlsKey, approved: false, now });
}

export type EnrollDeps = {
  store: VersionedStore;
  getText(key: string): Promise<string | null>;
  putText(key: string, body: string): Promise<void>;
  /** 本机持有集群 CA 时给已在册的成员直接签证书；其余等 mos-member approve。 */
  ca: KeyObject | null;
  /** 一次性加入令牌的 sha256。对上就自动批准。 */
  joinTokenHash?: string | null | (() => string | null);
  caPublicKey: string;
  days: number;
  now?: () => number;
  log?: (line: string) => void;
};

/** 在册或排空中、登记了 TLS 公钥的成员，证书缺了或快到期就签一张，写进记录。返回是否签了。 */
export async function issueMemberTls(deps: Pick<EnrollDeps, "getText" | "putText" | "caPublicKey" | "days">, ca: KeyObject, member: Member, now: number): Promise<boolean> {
  if (!member.tlsKey || (member.status !== "active" && member.status !== "draining")) return false;
  if (!(await deps.getText(TLS_CA_KEY))) await deps.putText(TLS_CA_KEY, caCertificate(ca));
  const hosts = memberTlsHosts(member);
  const current = await deps.getText(tlsCertKey(member.id));
  if (!tlsNeedsRenewal(current, { nodeId: member.id, tlsKey: member.tlsKey, hosts, caPublicKey: deps.caPublicKey, now })) return false;
  await deps.putText(tlsCertKey(member.id), issueTlsCertificate(ca, { nodeId: member.id, tlsKey: member.tlsKey, hosts, now, days: deps.days }));
  return true;
}

function text(status: number, body: string): Response {
  return new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
}

export function enrollHandler(deps: EnrollDeps): (req: Request) => Promise<Response> {
  const now = deps.now ?? Date.now;
  return async (req) => {
    const url = new URL(req.url);
    try {
      if (req.method === "GET" && url.pathname === "/ca") {
        const pem = await deps.getText(TLS_CA_KEY);
        return pem ? text(200, pem) : text(404, "集群 CA 证书还没发布");
      }
      const cert = /^\/cert\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})$/.exec(url.pathname);
      if (req.method === "GET" && cert) {
        const pem = await deps.getText(tlsCertKey(cert[1]!));
        return pem ? text(200, pem) : text(404, "还没签");
      }
      if (req.method === "POST" && url.pathname === "/join") {
        const raw = await req.text();
        if (raw.length > MAX_BODY) return text(413, "请求太大");
        const signed = JSON.parse(raw) as SignedEnroll;
        const request = verifyEnroll(signed, now());
        const change = await changeMember(deps.store, request.id, (cur) => decideEnroll(cur, request, now()));
        let member = change.member!;
        const token = typeof signed.token === "string" ? signed.token.trim() : "";
        const expectHash = typeof deps.joinTokenHash === "function" ? deps.joinTokenHash() : deps.joinTokenHash;
        if (expectHash && token && createHash("sha256").update(token).digest("hex") === expectHash && member.status === "pending") {
          const approved = await changeMember(deps.store, request.id, (cur) => decideStatus(cur, request.id, "active"));
          member = approved.member!;
        }
        let issued = false;
        if (deps.ca) issued = await issueMemberTls(deps, deps.ca, member, now());
        if (change.changed || issued) deps.log?.(`领证：${request.id} ${member.status}${issued ? "，已签 TLS 证书" : ""}`);
        return Response.json({ id: member.id, status: member.status });
      }
      return text(404, "没有这个路径");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return text(err instanceof MemberConflictError ? 409 : 400, message);
    }
  };
}
