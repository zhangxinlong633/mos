/**
 * 自动组网：从种子读成员表，成员变化时改写本机的队列对端文件。
 * dleveldb 和 s3dfs 的块节点表会自己跟上，只有 stardust 的队列对端要 Mos 写给它。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { queuePeerList } from "./cluster-config.ts";
import { memberStore } from "./member-store.ts";
import { readMemberTable, type Member, type MemberTable } from "./membership.ts";
import type { SystemEnv } from "./client.ts";
import { mosFetch, mosScheme } from "./tls-fetch.ts";

const SEED_TIMEOUT_MS = 3000;

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([
    work,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} ${ms}ms 没有回应`)), ms).unref?.()),
  ]);
}

/**
 * 依次试种子，读到一份成员表就用。种子都连不上时，只有本机自己就是种子才算第一台，
 * 从空表起步；否则报错，不拉起一台孤立的机器。
 */
export async function readSeedTable(
  env: SystemEnv,
  seeds: string[],
  selfRecord: string,
): Promise<{ members: Member[]; version: number; source: string }> {
  const errors: string[] = [];
  for (const seed of seeds) {
    if (seed === selfRecord) continue;
    const colon = seed.lastIndexOf(":");
    const seedEnv = { ...env, RECORD_HOST: seed.slice(0, colon), RECORD_PORT: seed.slice(colon + 1) };
    delete (seedEnv as Record<string, string | undefined>).RECORD_URL;
    try {
      const table = await withTimeout(readMemberTable(memberStore(seedEnv)), SEED_TIMEOUT_MS, `种子 ${seed}`);
      return { members: table.members, version: table.version, source: seed };
    } catch (err) {
      errors.push(`${seed}：${err instanceof Error ? err.message : err}`);
    }
  }
  if (seeds.includes(selfRecord)) return { members: [], version: 0, source: "本机是种子，从空表起步" };
  throw new Error(`种子都连不上，没有拉起：${errors.join("；") || "MOS_SEEDS 是空的"}`);
}

/**
 * 只留记录节点能连上的成员。成员表里在册但已经停了的机器不写进新机器的对端：
 * s3dfs 把索引环里连不上的成员算作不健康，它重启后会自己按种子重新加入。
 */
export async function reachableMembers(env: SystemEnv, members: Member[], timeoutMs = 1500): Promise<{ live: Member[]; skipped: string[] }> {
  const checks = await Promise.all(
    members.map(async (m) => {
      if (m.status === "retired" || !m.addresses.record) return false;
      try {
        const res = await mosFetch(env, `${mosScheme(env)}://${m.addresses.record}/_dleveldb/chord/ping`, { signal: AbortSignal.timeout(timeoutMs) });
        return res.ok;
      } catch {
        return false;
      }
    }),
  );
  return {
    live: members.filter((_, i) => checks[i]),
    skipped: members.filter((m, i) => !checks[i] && m.status !== "retired").map((m) => m.id),
  };
}

/** 写到临时文件再改名，stardust 重读时不会读到半份。返回是否有变化。 */
export function writeQueuePeers(file: string, members: MemberTable["members"], scheme: "http" | "https" = "http"): string | null {
  const text = queuePeerList(members, scheme);
  if (!text) return null;
  let current = "";
  try {
    current = readFileSync(file, "utf8").trim();
  } catch {
    // 第一次写。
  }
  if (current === text) return null;
  writeFileSync(`${file}.tmp`, `${text}\n`);
  renameSync(`${file}.tmp`, file);
  return text;
}

/** 记下见过的成员的记录地址，重启时和 MOS_SEEDS 一起当种子：只配了自己当种子的第一台也能找回集群。 */
export function saveKnownSeeds(file: string, members: Member[]): void {
  const seeds = members.filter((m) => m.status !== "retired" && m.addresses.record).map((m) => m.addresses.record!);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify({ seeds: [...new Set(seeds)].sort() }));
  renameSync(`${file}.tmp`, file);
}

export function knownSeeds(file: string): string[] {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { seeds?: unknown };
    return Array.isArray(parsed.seeds) ? parsed.seeds.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

/** 当时按机器数决定的设置，机器数变了只能重启生效的，列出来。 */
export function restartNeeded(env: SystemEnv, members: Member[]): string[] {
  const reasons: string[] = [];
  const live = members.filter((m) => m.status !== "retired");
  const zones = new Set(live.map((m) => m.zone ?? m.id));
  if (env.MOS_STRICT_LAYOUT === "0" && zones.size >= 3) {
    reasons.push(`故障域已有 ${zones.size} 个，s3dfs 严格布局要重启这台才会打开`);
  }
  return reasons;
}
