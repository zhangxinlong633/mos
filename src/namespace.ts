import { readFile } from "node:fs/promises";
import path from "node:path";

export async function loadSystemEnv(root: string): Promise<Record<string, string>> {
  const text = await readFile(path.join(root, "config", "system.env"), "utf8");
  const env: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    env[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
  }
  for (const key of ["MOS_NAMESPACE", "MOS_NODES", "MOS_PEERS"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

/** Mos 调用三套组件时带上的命名空间。组件自己不设默认值。 */
export function mosNamespace(env: Record<string, string>): string {
  const name = (env.MOS_NAMESPACE || "mos").trim();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,62})$/.test(name)) {
    throw new Error("MOS_NAMESPACE 只允许小写字母、数字和连字符");
  }
  return name;
}
