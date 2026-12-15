/**
 * Neo 工作台的会话模型。
 *
 * 会话落在分布式 KVDB 的 `neo/session/<id>`，消息落在
 * `neo/session/<id>/msg/<补零序号>`。换一台机器挂同一个命名空间，
 * 接着聊的还是同一段上下文——这正是 docs/ai.md 里缺的那一条。
 */

export type ChatRole = "user" | "assistant";

export type ChatMessage = {
  role: ChatRole;
  text: string;
  at: number;
  /** Neo 这次用了哪些工具，供右栏展开。 */
  tools?: string[];
  /** 前端展示的阶段提示（分段渐进时用过哪些阶段）。 */
  stages?: string[];
  attachments?: { kind: string; name?: string }[];
};

export type SessionRecord = {
  id: string;
  title: string;
  model?: string;
  createdAt: number;
  updatedAt: number;
  messages: number;
};

export function sessionKey(id: string): string {
  return `neo/session/${id}`;
}

export function sessionPrefix(id: string): string {
  return `neo/session/${id}/msg/`;
}

/** 序号补到 6 位，字典序即时间序，前缀扫直接按顺序拿。 */
export function messageKey(id: string, seq: number): string {
  return `${sessionPrefix(id)}${String(Math.max(0, Math.floor(seq))).padStart(6, "0")}`;
}

export const DEFAULT_TITLE = "新会话";
const TITLE_MAX = 24;

export function buildSession(input: {
  id: string;
  title?: string;
  model?: string;
  now?: number;
}): SessionRecord {
  const now = input.now ?? Date.now();
  return {
    id: input.id,
    title: input.title?.trim() || DEFAULT_TITLE,
    ...(input.model ? { model: input.model } : {}),
    createdAt: now,
    updatedAt: now,
    messages: 0,
  };
}

export function titleFrom(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return DEFAULT_TITLE;
  if (flat.length <= TITLE_MAX) return flat;
  // 省略号也算一个字符，整串不超过 TITLE_MAX。
  return `${flat.slice(0, TITLE_MAX - 1)}…`;
}

/** 追加一条消息；首个用户消息可顺带当标题。 */
export function appendMessage(
  session: SessionRecord,
  message: ChatMessage,
  opts: { titleFrom?: boolean } = {},
): SessionRecord {
  const next: SessionRecord = {
    ...session,
    messages: session.messages + 1,
    updatedAt: message.at,
  };
  const untitled = session.title === DEFAULT_TITLE;
  if (opts.titleFrom && message.role === "user" && untitled) {
    next.title = titleFrom(message.text);
  }
  return next;
}

export function sortSessions(sessions: SessionRecord[]): SessionRecord[] {
  return [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** 会话 id 只允许安全字符，避免拼出奇怪的对象键。 */
export function safeSessionId(raw: string | undefined): string {
  const cleaned = (raw ?? "").replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64);
  return cleaned || "default";
}
