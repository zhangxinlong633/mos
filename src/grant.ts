/**
 * 按命名空间授权。记录放在系统命名空间：grant/<主体>。
 * MOS_AUTHZ=1 才检查；没开时和从前一样，拿到本机令牌就能操作。
 */
import { deleteRecord, getRecord, putRecord, scanRecordKeys, type SystemEnv } from "./client.ts";
import { systemNamespace } from "./namespace.ts";

export const GRANT_ROLES = ["read", "submit", "ops"] as const;
export type GrantRole = (typeof GRANT_ROLES)[number];

export const ROLE_LABEL: Record<GrantRole, string> = {
  read: "只读",
  submit: "提交者",
  ops: "运维",
};

export type GrantRecord = {
  subject: string;
  roles: Record<string, GrantRole>;
};

const SUBJECT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const NAMESPACE = /^[a-z0-9](?:[a-z0-9-]{0,62})$/;
const RANK: Record<GrantRole, number> = { read: 1, submit: 2, ops: 3 };

export function authzEnabled(env: Record<string, string | undefined>): boolean {
  return env.MOS_AUTHZ?.trim() === "1";
}

export function grantKey(subject: string): string {
  return `grant/${subject}`;
}

export function parseRole(raw: string): GrantRole {
  if (raw === "read" || raw === "只读") return "read";
  if (raw === "submit" || raw === "提交者") return "submit";
  if (raw === "ops" || raw === "运维") return "ops";
  throw new Error(`角色只能是 read、submit、ops，收到 ${JSON.stringify(raw)}。`);
}

export function checkSubject(subject: string): string {
  const id = subject.trim();
  if (!SUBJECT.test(id)) throw new Error(`主体 ${JSON.stringify(subject)} 只能用字母、数字、点、下划线和短横线。`);
  return id;
}

export function checkNamespace(namespace: string): string {
  const name = namespace.trim();
  if (!NAMESPACE.test(name)) throw new Error(`命名空间 ${JSON.stringify(namespace)} 不合法。`);
  return name;
}

/** 操作需要的最低角色。 */
export function roleForOp(op: string): GrantRole {
  if (op === "list" || op === "get" || op === "wait" || op === "result" || op === "log" || op === "plan" || op === "cron-list" || op === "read-file" || op === "ai-resume") return "read";
  if (op === "submit" || op === "submit-batch" || op === "delete" || op === "file" || op === "cron" || op === "ai-decision") return "submit";
  if (op === "verify") return "ops";
  throw new Error(`不认识的操作 ${op}。`);
}

export function roleAllows(have: GrantRole | undefined, need: GrantRole): boolean {
  return !!have && RANK[have] >= RANK[need];
}

/** 工人只能写这件任务声明过的输出键。 */
export function outputWriteAllowed(
  files: { bucket: string; key: string }[],
  bucket: string,
  key: string,
): boolean {
  return files.some((file) => file.bucket === bucket && file.key === key);
}

/** 开了授权以后，业务文件只能靠预签名 URL 写，所以必须有 S3 密钥。 */
export function requireAuthzStorage(env: Record<string, string | undefined>, files: unknown[]): void {
  if (!authzEnabled(env) || files.length === 0) return;
  if (!(env.S3DFS_ACCESS_KEY ?? "").trim() || !(env.S3DFS_SECRET_KEY ?? "").trim()) {
    throw new GrantDenied("开了授权以后，任务写业务文件要有 S3 密钥，工人才能只拿到声明过的输出地址。");
  }
}

export async function readGrant(env: SystemEnv, subject: string): Promise<GrantRecord | null> {
  const raw = await getRecord(env, systemNamespace(env), grantKey(subject));
  if (!raw) return null;
  const parsed = JSON.parse(raw) as GrantRecord;
  if (!parsed || parsed.subject !== subject || !parsed.roles || typeof parsed.roles !== "object") {
    throw new Error(`授权记录 ${subject} 坏了。`);
  }
  return parsed;
}

export async function writeGrant(env: SystemEnv, record: GrantRecord): Promise<void> {
  await putRecord(env, systemNamespace(env), grantKey(record.subject), JSON.stringify(record));
}

export async function dropGrant(env: SystemEnv, subject: string): Promise<void> {
  await deleteRecord(env, systemNamespace(env), grantKey(subject));
}

export async function listGrants(env: SystemEnv): Promise<GrantRecord[]> {
  const keys = await scanRecordKeys(env, systemNamespace(env), "grant/", 1000);
  const out: GrantRecord[] = [];
  for (const key of keys) {
    const raw = await getRecord(env, systemNamespace(env), key);
    if (!raw) continue;
    const row = JSON.parse(raw) as GrantRecord;
    if (!row.roles || !Object.keys(row.roles).length) continue;
    out.push(row);
  }
  return out.sort((a, b) => a.subject.localeCompare(b.subject));
}

export class GrantDenied extends Error {
  constructor(message: string) {
    super(message);
  }
}

/** 没开授权时直接通过。开了以后，主体在该命名空间的角色不够就拒绝。 */
export async function requireGrant(
  env: SystemEnv,
  input: { subject: string; namespace: string; need: GrantRole },
): Promise<GrantRole | null> {
  if (!authzEnabled(env)) return null;
  const subject = checkSubject(input.subject);
  const namespace = checkNamespace(input.namespace);
  const record = await readGrant(env, subject);
  const have = record?.roles[namespace];
  if (!roleAllows(have, input.need)) {
    throw new GrantDenied(
      `${subject} 在命名空间 ${namespace} 没有${ROLE_LABEL[input.need]}权限` +
        (have ? `（现在是${ROLE_LABEL[have]}）` : ""),
    );
  }
  return have ?? null;
}
