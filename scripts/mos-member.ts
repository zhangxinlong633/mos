/**
 * 成员表命令行。
 * 用法：bun scripts/mos-member.ts list [--json]
 *       bun scripts/mos-member.ts join                 登记本机（up.sh 调用）
 *       bun scripts/mos-member.ts approve|drain|activate|retire <编号>
 *       bun scripts/mos-member.ts watch [秒]            按版本号增量拉取，有变化就打印
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { arch, hostname, platform } from "node:os";
import { resolve } from "node:path";
import { openClient } from "../src/client.ts";
import { clusterLayout } from "../src/cluster-config.ts";
import { auditMemberChange, memberStore } from "../src/member-store.ts";
import {
  MemberConflictError,
  STATUS_LABEL,
  changeMember,
  decideJoin,
  decideStatus,
  hostFingerprint,
  pullMemberTable,
  readMemberTable,
  type Member,
  type MemberStatus,
  type MemberTable,
} from "../src/membership.ts";
import { localNodeId } from "../src/node-identity.ts";

const root = resolve(import.meta.dir, "..");
const { env } = await openClient(root);
const store = memberStore(env);
const [command = "list", ...args] = process.argv.slice(2);
const self = localNodeId(env);
const actor = process.env.MOS_ACTOR || process.env.USER || "operator";

function machineId(): string {
  try {
    return readFileSync("/etc/machine-id", "utf8").trim();
  } catch {
    // 不是 Linux，下面试 macOS。
  }
  if (platform() === "darwin") {
    const out = spawnSync("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], { encoding: "utf8" });
    return /"IOPlatformUUID" = "([^"]+)"/.exec(out.stdout ?? "")?.[1] ?? "";
  }
  return "";
}

function gitVersion(): string {
  const out = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" });
  return out.status === 0 ? out.stdout.trim() : "unknown";
}

function line(m: Member): string {
  const addr = Object.entries(m.addresses).map(([k, v]) => `${k}=${v}`).join(" ");
  return `${m.id.padEnd(16)} ${STATUS_LABEL[m.status].padEnd(4)} ${m.hostname.padEnd(20)} rev ${String(m.rev).padEnd(5)} ${m.roles.join(",")}  ${addr}`;
}

function print(table: MemberTable): void {
  console.log(`成员表版本 ${table.version}，${table.members.length} 台`);
  for (const m of table.members) console.log(line(m));
}

async function join(): Promise<void> {
  const { vars } = clusterLayout(env, self);
  const queuePort = env.STARDUST_QUEUE_PORT || "9750";
  const host = hostname();
  const change = await changeMember(store, self, (cur) =>
    decideJoin(cur, {
      id: self,
      hostFingerprint: hostFingerprint({ hostname: host, os: platform(), arch: arch(), machineId: machineId() }),
      hostname: host,
      addresses: {
        record: vars.MOS_REC_ADVERTISE,
        index: vars.MOS_IDX_ADVERTISE,
        block: vars.MOS_BLOCK_ADVERTISE,
        queue: `${vars.MOS_QUEUE_BIND}:${queuePort}`,
      },
      roles: ["record", "index", "block", "queue", "worker"],
      version: gitVersion(),
      // 能走到这里说明本机写在配置里（单机，或在 MOS_CLUSTER 里）。只配种子、待批准的登记要等 1.2、1.3。
      approved: true,
      now: Date.now(),
    }),
  );
  await auditMemberChange(env, { actor, node: self, action: "member.join", change });
  const m = change.member!;
  console.log(change.changed ? `已登记 ${line(m)}（成员表版本 ${change.version}）` : `已在成员表里 ${line(m)}`);
}

const STATUS_COMMANDS: Record<string, MemberStatus> = {
  approve: "active",
  activate: "active",
  drain: "draining",
  retire: "retired",
};

async function setStatus(id: string | undefined, to: MemberStatus): Promise<void> {
  if (!id) throw new Error(`用法：mos-member ${command} <编号>`);
  const change = await changeMember(store, id, (cur) => decideStatus(cur, id, to));
  await auditMemberChange(env, { actor, node: self, action: `member.${command}`, change });
  console.log(change.changed ? `${id} 改为${STATUS_LABEL[to]}（成员表版本 ${change.version}）` : `${id} 已经是${STATUS_LABEL[to]}`);
}

async function watch(seconds: number): Promise<void> {
  let table: MemberTable | null = null;
  for (;;) {
    const next: MemberTable = await pullMemberTable(store, table);
    if (next !== table) {
      const before = new Map((table?.members ?? []).map((m) => [m.id, m]));
      if (!table) print(next);
      else for (const m of next.members) if (before.get(m.id)?.rev !== m.rev) console.log(`v${next.version} ${line(m)}`);
      table = next;
    }
    await new Promise((r) => setTimeout(r, seconds * 1000));
  }
}

try {
  if (command === "list") {
    const table = await readMemberTable(store);
    if (args.includes("--json")) console.log(JSON.stringify(table, null, 2));
    else print(table);
  } else if (command === "join") {
    await join();
  } else if (command in STATUS_COMMANDS) {
    await setStatus(args[0], STATUS_COMMANDS[command]);
  } else if (command === "watch") {
    await watch(Number(args[0] ?? 2));
  } else {
    throw new Error(`不认识的命令 ${command}。可用：list、join、approve、drain、activate、retire、watch`);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(err instanceof MemberConflictError ? 3 : 1);
}
