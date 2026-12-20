/**
 * 集群密钥：加密后放进系统命名空间。任务按名字引用，日志里遮掉值。
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { getRecord, putRecord, scanRecordKeys, type SystemEnv } from "./client.ts";
import { systemNamespace } from "./namespace.ts";

export type SecretRecord = {
  name: string;
  current: string;
  previous?: string;
  rotatedAt: number;
};

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export function checkSecretName(name: string): string {
  const id = name.trim();
  if (!NAME.test(id)) throw new Error(`密钥名 ${JSON.stringify(name)} 只能用字母、数字和下划线，并且以字母或下划线开头。`);
  return id;
}

function masterKey(env: Record<string, string | undefined>): Buffer {
  const raw = (env.MOS_SECRET_KEY || env.MOS_NODE_CA || env.STARDUST_TOKEN || "").trim();
  if (!raw) throw new Error("存放密钥要设置 MOS_SECRET_KEY。");
  return createHash("sha256").update(raw).digest();
}

export function seal(env: Record<string, string | undefined>, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", masterKey(env), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

export function openSeal(env: Record<string, string | undefined>, packed: string): string {
  const buf = Buffer.from(packed, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const body = buf.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", masterKey(env), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
}

function secretKey(name: string): string {
  return `secret/${name}`;
}

export async function putSecret(env: SystemEnv, name: string, value: string): Promise<void> {
  const id = checkSecretName(name);
  const current = await readSecretRecord(env, id);
  const record: SecretRecord = {
    name: id,
    current: seal(env, value),
    ...(current ? { previous: current.current } : {}),
    rotatedAt: Date.now(),
  };
  await putRecord(env, systemNamespace(env), secretKey(id), JSON.stringify(record));
}

export async function readSecretRecord(env: SystemEnv, name: string): Promise<SecretRecord | null> {
  const raw = await getRecord(env, systemNamespace(env), secretKey(checkSecretName(name)));
  return raw ? JSON.parse(raw) as SecretRecord : null;
}

export async function readSecret(env: SystemEnv, name: string): Promise<string | null> {
  const record = await readSecretRecord(env, name);
  return record ? openSeal(env, record.current) : null;
}

export async function listSecrets(env: SystemEnv): Promise<string[]> {
  const keys = await scanRecordKeys(env, systemNamespace(env), "secret/", 1000);
  return keys.map((key) => key.slice("secret/".length)).filter(Boolean).sort();
}

export async function dropSecret(env: SystemEnv, name: string): Promise<void> {
  const { deleteRecord } = await import("./client.ts");
  await deleteRecord(env, systemNamespace(env), secretKey(checkSecretName(name)));
}

export async function resolveSecrets(env: SystemEnv, names: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const name of names) {
    const value = await readSecret(env, name);
    if (value == null) throw new Error(`没有密钥 ${name}。`);
    out[name] = value;
  }
  return out;
}

export function redactSecrets(text: string, values: Iterable<string>): string {
  let out = text;
  for (const value of values) {
    if (!value) continue;
    out = out.split(value).join("***");
  }
  return out;
}
