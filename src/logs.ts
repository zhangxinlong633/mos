import { getTaskLog, type SystemEnv } from "./client.ts";

export async function searchTaskLogs(
  env: SystemEnv,
  ids: string[],
  query: string,
): Promise<{ id: string; hits: string[] }[]> {
  const needle = query.trim();
  const out: { id: string; hits: string[] }[] = [];
  for (const id of ids) {
    const text = await getTaskLog(env, id).catch(() => "");
    const hits = text.split("\n").filter((line) => !needle || line.includes(needle)).slice(0, 50);
    if (hits.length) out.push({ id, hits });
  }
  return out;
}
