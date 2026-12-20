/** 把成员表接到 dleveldb 的系统命名空间上。 */
import { auditKey, buildAuditEntry } from "./audit.ts";
import { getRecordVersioned, putRecord, putRecordIf, scanRecordKeys, type SystemEnv } from "./client.ts";
import { STATUS_LABEL, type MemberChange, type VersionedStore } from "./membership.ts";
import { systemNamespace } from "./namespace.ts";

export function memberStore(env: SystemEnv): VersionedStore {
  const ns = systemNamespace(env);
  return {
    get: (key) => getRecordVersioned(env, ns, key),
    putIf: (key, body, expect) => putRecordIf(env, ns, key, body, expect),
    scan: (prefix, maxKeys) => scanRecordKeys(env, ns, prefix, maxKeys),
  };
}

// 多台机器同一毫秒写审计时，随机起点让键不容易撞上。
let auditSeq = Math.floor(Math.random() * 10_000);

/** 成员变更写进系统命名空间的审计；没有实际变更不写。 */
export async function auditMemberChange(
  env: SystemEnv,
  input: { actor: string; node: string; action: string; change: MemberChange; now?: number },
): Promise<void> {
  const { change } = input;
  if (!change.changed || !change.member) return;
  const now = input.now ?? Date.now();
  const ns = systemNamespace(env);
  const from = change.previous ? STATUS_LABEL[change.previous.status] : "无";
  const entry = buildAuditEntry({
    actor: input.actor,
    action: input.action,
    target: `member/${change.member.id}`,
    ok: true,
    namespace: ns,
    node: input.node,
    now,
    detail: { from, to: STATUS_LABEL[change.member.status], version: change.version },
  });
  await writeSystemAudit(env, now, entry);
}

/** 凭证签发、吊销这类不改成员表的动作。 */
export async function auditMemberEvent(
  env: SystemEnv,
  input: { actor: string; node: string; action: string; id: string; ok?: boolean; detail?: Record<string, unknown>; error?: string },
): Promise<void> {
  const now = Date.now();
  const entry = buildAuditEntry({
    actor: input.actor,
    action: input.action,
    target: `member/${input.id}`,
    ok: input.ok ?? true,
    namespace: systemNamespace(env),
    node: input.node,
    now,
    detail: input.detail,
    error: input.error,
  });
  await writeSystemAudit(env, now, entry);
}

async function writeSystemAudit(env: SystemEnv, now: number, entry: unknown): Promise<void> {
  auditSeq = (auditSeq + 1) % 10_000;
  await putRecord(env, systemNamespace(env), auditKey({ now, seq: auditSeq }), JSON.stringify(entry));
}
