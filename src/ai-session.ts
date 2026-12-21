/**
 * AI 对话决策与跨节点上下文落账：
 * 把 Neo 对话里的提交/确认决策写入分布式 KVDB 的业务命名空间（如 mos），
 * 使任意节点上的 Neo 仅凭命名空间即可续接最近一次会话上下文与关联任务/文件。
 */
import { getRecord, putRecord, type SystemEnv } from "./client.ts";

export type AiDecision = {
  at: number;
  node: string;
  actor: string;
  kind: "submit" | "confirm" | "note";
  summary: string;
  jobId?: string;
  files?: string[];
};

export type AiSessionRecord = {
  sessionId: string;
  namespace: string;
  updatedAt: number;
  decisions: AiDecision[];
};

export function aiSessionKey(sessionId: string): string {
  const safe = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "default";
  return `ai/session/${safe}`;
}

export async function recordAiDecision(
  env: SystemEnv,
  namespace: string,
  sessionId: string,
  decision: AiDecision,
): Promise<AiSessionRecord> {
  const key = aiSessionKey(sessionId);
  const existingRaw = await getRecord(env, namespace, key).catch(() => null);
  const current: AiSessionRecord = existingRaw
    ? (JSON.parse(existingRaw) as AiSessionRecord)
    : { sessionId, namespace, updatedAt: decision.at, decisions: [] };

  const updated: AiSessionRecord = {
    sessionId,
    namespace,
    updatedAt: decision.at,
    decisions: [...current.decisions.slice(-49), decision],
  };

  await putRecord(env, namespace, key, JSON.stringify(updated));
  await putRecord(env, namespace, "ai/latest", sessionId);
  return updated;
}

/** 另一台机器仅凭命名空间即可读回最近一次 AI 会话决策上下文。 */
export async function resumeAiSession(
  env: SystemEnv,
  namespace: string,
  sessionId?: string,
): Promise<AiSessionRecord | null> {
  const targetId = sessionId || (await getRecord(env, namespace, "ai/latest").catch(() => null));
  if (!targetId) return null;
  const raw = await getRecord(env, namespace, aiSessionKey(targetId)).catch(() => null);
  if (!raw) return null;
  return JSON.parse(raw) as AiSessionRecord;
}
