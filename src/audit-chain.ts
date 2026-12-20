/**
 * 审计摘要链。每条带上一条的摘要，改过历史就能发现断在哪。
 */
import { createHash } from "node:crypto";
import type { AuditEntry } from "./audit.ts";

export function auditDigest(entry: AuditEntry, prev: string): string {
  const body = JSON.stringify({
    actor: entry.actor,
    action: entry.action,
    target: entry.target,
    ok: entry.ok,
    namespace: entry.namespace,
    at: entry.at,
    error: entry.error ?? "",
    prev,
  });
  return createHash("sha256").update(body).digest("hex");
}

export function chainAudit(entries: Array<AuditEntry & { prev?: string; digest?: string }>): Array<AuditEntry & { prev: string; digest: string }> {
  let prev = "0".repeat(64);
  return entries.map((entry) => {
    const digest = auditDigest(entry, prev);
    const row = { ...entry, prev, digest };
    prev = digest;
    return row;
  });
}

export function findAuditBreak(entries: Array<AuditEntry & { prev?: string; digest?: string }>): string | null {
  let prev = "0".repeat(64);
  for (const entry of entries) {
    const digest = auditDigest(entry, prev);
    if (entry.prev !== prev || entry.digest !== digest) return entry.key ?? `${entry.at}`;
    prev = digest;
  }
  return null;
}
