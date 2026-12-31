/**
 * 网关本地账号和签名会话。打开 MOS_LOGIN=1 后，操作按登录的人记账。
 * 支持 tokenVersion 会话版本：改密、主动踢下线或删号后，旧会话立刻失效。
 */
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { deleteRecord, getRecord, putRecord, scanRecordKeys, type SystemEnv } from "./client.ts";
import { systemNamespace } from "./namespace.ts";

export type UserRecord = {
  name: string;
  salt: string;
  hash: string;
  createdAt: number;
  /** 会话版本号；改密或踢下线时递增，旧 token 立即作废。 */
  tokenVersion?: number;
};

export type Session = {
  name: string;
  expiresAt: number;
  ver?: number;
};

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SESSION_MS = 12 * 60 * 60_000;
const USER_VER_CACHE_MS = 5_000;
const userVerCache = new Map<string, { at: number; exists: boolean; version: number }>();

export function invalidateUserSessionCache(name?: string): void {
  if (name) userVerCache.delete(name.trim());
  else userVerCache.clear();
}

export function loginEnabled(env: Record<string, string | undefined>): boolean {
  return env.MOS_LOGIN?.trim() === "1";
}

export function checkUserName(name: string): string {
  const id = name.trim();
  if (!NAME.test(id)) throw new Error(`用户名 ${JSON.stringify(name)} 只能用字母、数字、点、下划线和短横线。`);
  return id;
}

function userKey(name: string): string {
  return `user/${name}`;
}

function hashPassword(password: string, salt: Buffer): string {
  return scryptSync(password, salt, 32).toString("base64");
}

export async function putUser(env: SystemEnv, name: string, password: string): Promise<UserRecord> {
  const id = checkUserName(name);
  if (password.length < 8) throw new Error("密码至少 8 个字符。");
  const prev = await readUser(env, id).catch(() => null);
  const nextVer = (prev?.tokenVersion ?? 0) + 1;
  const salt = randomBytes(16);
  const record: UserRecord = {
    name: id,
    salt: salt.toString("base64"),
    hash: hashPassword(password, salt),
    createdAt: prev?.createdAt ?? Date.now(),
    tokenVersion: nextVer,
  };
  await putRecord(env, systemNamespace(env), userKey(id), JSON.stringify(record));
  invalidateUserSessionCache(id);
  return record;
}

export async function readUser(env: SystemEnv, name: string): Promise<UserRecord | null> {
  const raw = await getRecord(env, systemNamespace(env), userKey(checkUserName(name)));
  return raw ? JSON.parse(raw) as UserRecord : null;
}

export async function listUsers(env: SystemEnv): Promise<string[]> {
  const keys = await scanRecordKeys(env, systemNamespace(env), "user/", 1000);
  return keys.map((key) => key.slice("user/".length)).filter(Boolean).sort();
}

export async function deleteUser(env: SystemEnv, name: string): Promise<boolean> {
  const id = checkUserName(name);
  const deleted = await deleteRecord(env, systemNamespace(env), userKey(id));
  invalidateUserSessionCache(id);
  return deleted;
}

export async function revokeUserSessions(env: SystemEnv, name: string): Promise<number> {
  const id = checkUserName(name);
  const prev = await readUser(env, id);
  if (!prev) throw new Error(`账号 ${id} 不存在。`);
  const nextVer = (prev.tokenVersion ?? 1) + 1;
  const next: UserRecord = { ...prev, tokenVersion: nextVer };
  await putRecord(env, systemNamespace(env), userKey(id), JSON.stringify(next));
  invalidateUserSessionCache(id);
  return nextVer;
}

export async function changePassword(env: SystemEnv, name: string, oldPassword: string, newPassword: string): Promise<UserRecord> {
  const id = checkUserName(name);
  if (!(await verifyPassword(env, id, oldPassword))) {
    throw new Error("原密码不对");
  }
  return await putUser(env, id, newPassword);
}

export async function verifyPassword(env: SystemEnv, name: string, password: string): Promise<boolean> {
  const user = await readUser(env, name);
  if (!user) return false;
  const got = Buffer.from(hashPassword(password, Buffer.from(user.salt, "base64")));
  const expect = Buffer.from(user.hash);
  return got.length === expect.length && timingSafeEqual(got, expect);
}

/** 校验已签名会话是否仍有效（账号未被删且 tokenVersion 未递增）。带 5s 内存缓存，变更时即时失效。 */
export async function verifyActiveSession(
  env: SystemEnv,
  session: Session | null,
  opts?: { readUserFn?: (name: string) => Promise<UserRecord | null>; now?: number },
): Promise<boolean> {
  if (!session?.name) return false;
  const now = opts?.now ?? Date.now();
  const cached = !opts?.readUserFn ? userVerCache.get(session.name) : undefined;
  if (cached && now - cached.at < USER_VER_CACHE_MS) {
    return cached.exists && cached.version === (session.ver ?? 1);
  }
  const reader = opts?.readUserFn ?? ((n: string) => readUser(env, n));
  const user = await reader(session.name).catch(() => null);
  const exists = Boolean(user);
  const version = user?.tokenVersion ?? 1;
  if (!opts?.readUserFn) {
    if (userVerCache.size > 1024) userVerCache.clear();
    userVerCache.set(session.name, { at: now, exists, version });
  }
  return exists && version === (session.ver ?? 1);
}

function sessionSecret(env: Record<string, string | undefined>): string {
  const secret = (env.MOS_SESSION_SECRET || env.STARDUST_TOKEN || "").trim();
  if (!secret) throw new Error("打开登录要设置 MOS_SESSION_SECRET 或 STARDUST_TOKEN。");
  return secret;
}

export function signSession(
  env: Record<string, string | undefined>,
  name: string,
  now = Date.now(),
  ttlMs = SESSION_MS,
  ver = 1,
): string {
  const payload = Buffer.from(
    JSON.stringify({ name: checkUserName(name), expiresAt: now + ttlMs, ver } satisfies Session),
  ).toString("base64url");
  const sig = createHmac("sha256", sessionSecret(env)).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function readSession(env: Record<string, string | undefined>, token: string | null | undefined, now = Date.now()): Session | null {
  if (!token) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expect = createHmac("sha256", sessionSecret(env)).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Session;
    if (!session?.name || !Number.isFinite(session.expiresAt) || session.expiresAt <= now) return null;
    return session;
  } catch {
    return null;
  }
}

export function sessionFromRequest(req: Request): string | null {
  const cookie = req.headers.get("cookie") ?? "";
  const match = /(?:^|;\s*)mos_session=([^;]+)/.exec(cookie);
  if (match?.[1]) return decodeURIComponent(match[1]);
  const header = req.headers.get("x-mos-session")?.trim();
  return header || null;
}

export function isSecureRequest(req: Request, scheme: string): boolean {
  if (scheme === "https") return true;
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  return proto === "https";
}

export function sessionCookieHeader(token: string, opts: { secure: boolean; maxAgeSec?: number }): string {
  const maxAge = Math.max(0, Math.floor(opts.maxAgeSec ?? SESSION_MS / 1000));
  return `mos_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${opts.secure ? "; Secure" : ""}`;
}

export function clearSessionCookieHeader(opts: { secure: boolean }): string {
  return `mos_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${opts.secure ? "; Secure" : ""}`;
}
