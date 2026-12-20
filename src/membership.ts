/**
 * 成员表：集群里有哪些机器，放在 dleveldb 的系统命名空间里。
 *
 * 唯一的提交点是对 `member-head` 的一次条件写入，记录里带着这次变更后的
 * 完整成员。提交之后再写 `member-log/<版本>` 和 `member/<id>`；下一个写入者
 * 提交前先补齐上一条，所以写入者中途退出也不会丢变更，任何时刻最多只有
 * head 里那一条还没落到 log 和 member 上。读者按版本号增量拉取。
 */
import { createHash } from "node:crypto";
import type { Capacity } from "./resources.ts";

export const MEMBER_STATUSES = ["pending", "active", "draining", "retired"] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

export const STATUS_LABEL: Record<MemberStatus, string> = {
  pending: "待批",
  active: "在册",
  draining: "排空中",
  retired: "已退役",
};

export const MEMBER_ROLES = ["record", "index", "block", "queue", "worker", "gateway"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export type MemberAddresses = { record?: string; index?: string; block?: string; queue?: string };

export type Member = {
  id: string;
  hostFingerprint: string;
  hostname: string;
  addresses: MemberAddresses;
  roles: MemberRole[];
  /** 本机 Mos 的版本（提交号），不是成员表版本。 */
  version: string;
  /** 节点公钥（开启节点认证时），base64 的 SPKI DER。 */
  publicKey?: string;
  /** 节点 TLS 公钥（开启传输加密时），base64 的 SPKI DER，P-256。集群 CA 按它签 TLS 证书。 */
  tlsKey?: string;
  /** 系统、架构、是否跑 Wasm，签发凭证时据此生成允许的标签。 */
  platform?: { os: string; arch: string; wasm: boolean };
  /** 核定容量：首次登记时的探测值，之后只由运维改。派发按它计。 */
  capacity?: Capacity;
  /** 最近一次登记时本机探测到的容量。 */
  reportedCapacity?: Capacity;
  /** 运维自己配的 STARDUST_LABELS（不含 mos. 开头的），凭证里一并允许。 */
  extraLabels?: string[];
  /** 故障域（机架、机房），s3dfs 按它把副本分开放。没有时按编号算。 */
  zone?: string;
  /** 机架。没有时按 zone 算。 */
  rack?: string;
  joinedAt: number;
  status: MemberStatus;
  updatedAt: number;
  /** 最后一次变更时的成员表版本。 */
  rev: number;
};

export type MemberTable = { version: number; members: Member[] };

/** 带版本号的记录读写。expect 为 null 表示要求键不存在。 */
export type VersionedStore = {
  get(key: string): Promise<{ body: string; version: string } | null>;
  putIf(key: string, body: string, expect: string | null): Promise<boolean>;
  scan(prefix: string, maxKeys: number): Promise<string[]>;
};

export const HEAD_KEY = "member-head";
const MEMBER_PREFIX = "member/";
const LOG_PREFIX = "member-log/";
const ATTEMPTS = 32;
/** 落后太多就整表重读，不逐条追日志。 */
const MAX_LOG_CATCHUP = 256;
const MAX_MEMBERS = 10_000;

type Head = { version: number; member?: Member };

export function memberKey(id: string): string {
  return `${MEMBER_PREFIX}${id}`;
}

export function logKey(version: number): string {
  return `${LOG_PREFIX}${String(version).padStart(12, "0")}`;
}

/** 主机指纹只看机器本身，不含节点编号和能力，换编号或加能力不算换机器。 */
export function hostFingerprint(input: { hostname: string; os: string; arch: string; machineId?: string }): string {
  const parts = [input.machineId?.trim() || "", input.hostname, input.os, input.arch];
  return `sha256:${createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 32)}`;
}

function parse<T>(raw: string | undefined, what: string): T {
  try {
    return JSON.parse(raw ?? "") as T;
  } catch {
    throw new Error(`成员表里的 ${what} 不是合法 JSON。`);
  }
}

async function readHead(store: VersionedStore): Promise<{ head: Head; token: string | null }> {
  const found = await store.get(HEAD_KEY);
  if (!found) return { head: { version: 0 }, token: null };
  return { head: parse<Head>(found.body, HEAD_KEY), token: found.version };
}

/** 把 head 里的那条变更落到 log 和 member/<id> 上，可重复执行。 */
async function materialize(store: VersionedStore, head: Head): Promise<void> {
  const member = head.member;
  if (!member) return;
  const entry = JSON.stringify(member);
  const log = logKey(head.version);
  if (!(await store.get(log))) await store.putIf(log, entry, null);
  for (let i = 0; i < ATTEMPTS; i += 1) {
    const cur = await store.get(memberKey(member.id));
    if (cur && parse<Member>(cur.body, memberKey(member.id)).rev >= member.rev) return;
    if (await store.putIf(memberKey(member.id), entry, cur?.version ?? null)) return;
  }
  throw new Error(`成员 ${member.id} 落不下去：一直在和别的写入者冲突。`);
}

function backoff(attempt: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.random() * Math.min(200, 5 * 2 ** attempt)));
}

export type MemberChange = {
  changed: boolean;
  version: number;
  previous: Member | null;
  member: Member | null;
};

/**
 * 在成员表上做一次变更。decide 拿到当前成员（不存在时为 null），返回新成员，
 * 或返回 null 表示不用改。decide 可能因冲突被调用多次，不要在里面做副作用。
 */
export async function changeMember(
  store: VersionedStore,
  id: string,
  decide: (current: Member | null) => Omit<Member, "rev" | "updatedAt"> | null,
  now: () => number = Date.now,
): Promise<MemberChange> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const { head, token } = await readHead(store);
    await materialize(store, head);
    const found = await store.get(memberKey(id));
    const current = found ? parse<Member>(found.body, memberKey(id)) : null;
    const decided = decide(current);
    if (!decided) return { changed: false, version: head.version, previous: current, member: current };
    if (decided.id !== id) throw new Error(`成员编号不能从 ${id} 改成 ${decided.id}。`);
    const version = head.version + 1;
    const member: Member = { ...decided, rev: version, updatedAt: now() };
    if (await store.putIf(HEAD_KEY, JSON.stringify({ version, member } satisfies Head), token)) {
      await materialize(store, { version, member }).catch(() => {
        // 下一个写入者或读者会补上。
      });
      return { changed: true, version, previous: current, member };
    }
    await backoff(attempt);
  }
  throw new Error("成员表一直在被别人改，写不进去，请稍后重试。");
}

/** 整表读取：扫 member/ 再逐个读，用 head 里那条补上还没落下的变更。 */
export async function readMemberTable(store: VersionedStore): Promise<MemberTable> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const { head } = await readHead(store);
    const keys = await store.scan(MEMBER_PREFIX, MAX_MEMBERS);
    const byId = new Map<string, Member>();
    for (const key of keys) {
      const found = await store.get(key);
      if (!found) continue;
      const member = parse<Member>(found.body, key);
      byId.set(member.id, member);
    }
    if (head.member && (byId.get(head.member.id)?.rev ?? 0) < head.member.rev) {
      byId.set(head.member.id, head.member);
    }
    // 读的过程中有新提交，拿到的可能是两个版本的混合，重读。
    const { head: after } = await readHead(store);
    if (after.version === head.version) {
      return { version: head.version, members: sortMembers([...byId.values()]) };
    }
    await backoff(attempt);
  }
  throw new Error("成员表一直在变，读不到一份完整的。");
}

function sortMembers(members: Member[]): Member[] {
  return members.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * 增量拉取：版本没变只花一次请求；落后 k 条读 k 条日志；
 * 没有本地副本、落后太多或日志缺口时整表重读。
 */
export async function pullMemberTable(store: VersionedStore, cached: MemberTable | null): Promise<MemberTable> {
  const { head } = await readHead(store);
  if (cached && cached.version === head.version) return cached;
  if (!cached || head.version < cached.version || head.version - cached.version > MAX_LOG_CATCHUP) {
    return readMemberTable(store);
  }
  const byId = new Map(cached.members.map((m) => [m.id, m]));
  for (let v = cached.version + 1; v < head.version; v += 1) {
    const found = await store.get(logKey(v));
    if (!found) return readMemberTable(store);
    const member = parse<Member>(found.body, logKey(v));
    byId.set(member.id, member);
  }
  if (head.member) byId.set(head.member.id, head.member);
  return { version: head.version, members: sortMembers([...byId.values()]) };
}

const TRANSITIONS: Record<MemberStatus, MemberStatus[]> = {
  pending: ["active", "retired"],
  active: ["draining", "retired"],
  draining: ["active", "retired"],
  retired: ["pending", "active"],
};

export function canTransition(from: MemberStatus, to: MemberStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export type JoinInput = {
  id: string;
  hostFingerprint: string;
  hostname: string;
  addresses: MemberAddresses;
  roles: MemberRole[];
  version: string;
  publicKey?: string;
  tlsKey?: string;
  platform?: { os: string; arch: string; wasm: boolean };
  reportedCapacity?: Capacity;
  extraLabels?: string[];
  zone?: string;
  rack?: string;
  /** 已获批准（比如写在 MOS_CLUSTER 里）的机器直接在册，否则待批。 */
  approved: boolean;
  now: number;
};

/**
 * 登记本机。同一编号已被另一台未退役的机器占用时拒绝；
 * 已退役的编号可以被重新登记。地址、角色、版本有变化才写。
 */
export function decideJoin(current: Member | null, input: JoinInput): Omit<Member, "rev" | "updatedAt"> | null {
  const fresh = {
    id: input.id,
    hostFingerprint: input.hostFingerprint,
    hostname: input.hostname,
    addresses: input.addresses,
    roles: [...input.roles].sort(),
    version: input.version,
    ...(input.publicKey ? { publicKey: input.publicKey } : {}),
    ...(input.tlsKey ? { tlsKey: input.tlsKey } : {}),
    ...(input.platform ? { platform: input.platform } : {}),
    ...(input.reportedCapacity ? { reportedCapacity: input.reportedCapacity } : {}),
    ...(input.extraLabels?.length ? { extraLabels: [...input.extraLabels].sort() } : {}),
    ...(input.zone ? { zone: input.zone } : {}),
    ...(input.rack ? { rack: input.rack } : {}),
  };
  const firstCapacity = input.reportedCapacity ? { capacity: input.reportedCapacity } : {};
  const startStatus: MemberStatus = input.approved ? "active" : "pending";
  if (!current) return { ...fresh, ...firstCapacity, joinedAt: input.now, status: startStatus };
  if (current.status === "retired") return { ...fresh, ...firstCapacity, joinedAt: input.now, status: startStatus };
  if (current.hostFingerprint !== input.hostFingerprint) {
    throw new MemberConflictError(current);
  }
  const status = current.status === "pending" && input.approved ? "active" : current.status;
  const same =
    status === current.status &&
    current.hostname === fresh.hostname &&
    current.version === fresh.version &&
    current.publicKey === fresh.publicKey &&
    current.tlsKey === fresh.tlsKey &&
    JSON.stringify(current.platform) === JSON.stringify(fresh.platform) &&
    JSON.stringify(current.reportedCapacity) === JSON.stringify(fresh.reportedCapacity) &&
    JSON.stringify(current.extraLabels) === JSON.stringify(fresh.extraLabels) &&
    current.zone === fresh.zone &&
    current.rack === fresh.rack &&
    JSON.stringify(current.addresses) === JSON.stringify(fresh.addresses) &&
    JSON.stringify(current.roles) === JSON.stringify(fresh.roles);
  if (same) return null;
  const capacity = current.capacity ?? fresh.reportedCapacity;
  return { ...fresh, ...(capacity ? { capacity } : {}), joinedAt: current.joinedAt, status };
}

export class MemberConflictError extends Error {
  constructor(readonly holder: Member) {
    super(
      `节点编号 ${holder.id} 已被主机 ${holder.hostname}（指纹 ${holder.hostFingerprint}，${STATUS_LABEL[holder.status]}）占用。` +
        `换一个 MOS_NODE_ID，或先在那台机器上执行 mos-member retire ${holder.id}。`,
    );
  }
}

export function decideStatus(current: Member | null, id: string, to: MemberStatus): Omit<Member, "rev" | "updatedAt"> | null {
  if (!current) throw new Error(`成员表里没有 ${id}。`);
  if (current.status === to) return null;
  if (!canTransition(current.status, to)) {
    throw new Error(`${id} 现在是${STATUS_LABEL[current.status]}，不能直接改成${STATUS_LABEL[to]}。`);
  }
  const { rev: _rev, updatedAt: _updatedAt, ...rest } = current;
  return { ...rest, status: to };
}

const CAPACITY_KEYS = ["cpu", "memoryMiB", "gpu"] as const;

export function sameCapacity(a: Capacity | undefined, b: Capacity | undefined): boolean {
  return !!a && !!b && CAPACITY_KEYS.every((key) => a[key] === b[key]);
}

export function capacityText(c: Capacity | undefined): string {
  return c ? `cpu=${c.cpu} memoryMiB=${c.memoryMiB} gpu=${c.gpu}` : "未记录";
}

/**
 * 改核定容量。只能下调到不超过本机最近一次探测值；
 * 传 "accept" 表示接受最近一次探测值（加卡、换机后重新核定）。
 */
export function decideCapacity(
  current: Member | null,
  id: string,
  to: Partial<Capacity> | "accept",
): Omit<Member, "rev" | "updatedAt"> | null {
  if (!current) throw new Error(`成员表里没有 ${id}。`);
  const reported = current.reportedCapacity;
  if (!reported) throw new Error(`${id} 没有上报过容量，先在那台机器上重新 up。`);
  let next: Capacity;
  if (to === "accept") {
    next = { ...reported };
  } else {
    const base = current.capacity ?? reported;
    next = { ...base, ...to };
    for (const key of CAPACITY_KEYS) {
      const n = next[key];
      if (!Number.isSafeInteger(n) || n < (key === "gpu" ? 0 : 1)) throw new Error(`${key} 不合法。`);
      if (n > reported[key]) throw new Error(`${key}=${n} 超过 ${id} 探测到的 ${reported[key]}，核定值只能下调。`);
    }
  }
  if (sameCapacity(current.capacity, next)) return null;
  const { rev: _rev, updatedAt: _updatedAt, ...rest } = current;
  return { ...rest, capacity: next };
}
