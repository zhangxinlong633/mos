/**
 * 统一审计。
 *
 * Mos 的管理动作（提交、取消、文件交接、启动节点）都要留痕，
 * 落在分布式 KVDB 的命名空间里，不写进 Agent 的私有会话。
 * 键形如 `audit/<毫秒时间戳>-<序号>`，前缀扫就能按时间拿到。
 */

export type AuditEntry = {
  actor: string;
  action: string;
  target: string;
  ok: boolean;
  namespace: string;
  /** 动作发生在哪个节点。 */
  node?: string;
  at: number;
  detail?: Record<string, unknown>;
  error?: string;
  key?: string;
  prev?: string;
  digest?: string;
};

export type AuditEntryInput = {
  actor: string;
  action: string;
  target: string;
  ok: boolean;
  namespace: string;
  node?: string;
  now?: number;
  seq?: number;
  detail?: Record<string, unknown>;
  error?: string;
};

const SEQ_WIDTH = 4;

export function auditKey(input: { now: number; seq?: number }): string {
  const seq = String(input.seq ?? 0).padStart(SEQ_WIDTH, "0");
  return `audit/${String(input.now).padStart(14, "0")}-${seq}`;
}

export function buildAuditEntry(input: AuditEntryInput): AuditEntry {
  const now = input.now ?? Date.now();
  const entry: AuditEntry = {
    actor: input.actor,
    action: input.action,
    target: input.target,
    ok: input.ok,
    namespace: input.namespace,
    at: now,
  };
  if (input.node) entry.node = input.node;
  if (input.detail) entry.detail = input.detail;
  if (input.error) entry.error = input.error;
  return entry;
}

export function sortAuditEntries(entries: AuditEntry[]): AuditEntry[] {
  return [...entries].sort((a, b) => {
    if (a.at !== b.at) return a.at - b.at;
    return (a.key ?? "").localeCompare(b.key ?? "");
  });
}

function stamp(at: number): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatAuditLine(entry: AuditEntry): string {
  const verdict = entry.ok ? "成功" : `失败（${entry.error ?? "原因未记"}）`;
  const actor = entry.node ? `${entry.actor}@${entry.node}` : entry.actor;
  return `${stamp(entry.at)}  ${actor}  ${entry.action}  ${entry.target}  ${verdict}`;
}
