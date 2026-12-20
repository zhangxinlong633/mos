import { readFile } from "node:fs/promises";
import { withClusterDefaults } from "./cluster-config.ts";
import path from "node:path";
import { tlsFiles } from "./node-tls.ts";

export async function loadSystemEnv(root: string): Promise<Record<string, string>> {
  const env: Record<string, string> = {};
  for (const name of ["system.env", "system.local.env"]) {
    let text = "";
    try {
      text = await readFile(path.join(root, "config", name), "utf8");
    } catch {
      // system.local.env 是可选的单机覆盖，没有时继续。
      if (name === "system.env") throw new Error(`读不到 config/${name}`);
      continue;
    }
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      env[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
    }
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (
      key.startsWith("MOS_") ||
      key.startsWith("RECORD_") ||
      key.startsWith("S3DFS_") ||
      key.startsWith("STARDUST_") ||
      key.startsWith("DLEVELDB_")
    ) {
      env[key] = value;
    }
  }
  if (env.MOS_TLS?.trim() === "1") {
    const files = tlsFiles(root, env);
    env.MOS_TLS_CERT ||= files.cert;
    env.MOS_TLS_KEY ||= files.key;
    env.MOS_TLS_CA ||= files.ca;
  }
  return withClusterDefaults(env);
}

const NAMESPACE = /^[a-z0-9](?:[a-z0-9-]{0,62})$/;

/** Mos 调用三套组件时带上的命名空间。组件自己不设默认值。 */
export function mosNamespace(env: Record<string, string>): string {
  const name = (env.MOS_NAMESPACE || "mos").trim();
  if (!NAMESPACE.test(name)) {
    throw new Error("MOS_NAMESPACE 只允许小写字母、数字和连字符");
  }
  return name;
}

/** 集群级记录（成员表等）所在的命名空间，不随业务命名空间变。 */
export function systemNamespace(env: Record<string, string>): string {
  const name = (env.MOS_SYSTEM_NAMESPACE || "mos-system").trim();
  if (!NAMESPACE.test(name)) {
    throw new Error("MOS_SYSTEM_NAMESPACE 只允许小写字母、数字和连字符");
  }
  if (name === mosNamespace(env)) {
    throw new Error("MOS_SYSTEM_NAMESPACE 不能和 MOS_NAMESPACE 相同。");
  }
  return name;
}
