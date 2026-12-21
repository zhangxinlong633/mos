/**
 * 成员表命令行。
 * 用法：bun scripts/mos-member.ts list [--json]
 *       bun scripts/mos-member.ts join                 登记本机（up.sh 调用）
 *       bun scripts/mos-member.ts credential           本机凭证缺失或快过期时签发（up.sh 在 stardust 起来后调用）
 *       bun scripts/mos-member.ts approve|drain|activate|retire <编号>
 *       bun scripts/mos-member.ts capacity <编号> accept|cpu=N memoryMiB=N gpu=N
 *                                                    改核定容量：接受最近一次探测值，或下调某几项
 *       bun scripts/mos-member.ts labels               按核定容量输出本机工人该声明的标签（up.sh 调用）
 *       bun scripts/mos-member.ts renew                给快过期的在册成员重签凭证和 TLS 证书
 *       bun scripts/mos-member.ts ca                   生成集群 CA，打印要写进 MOS_NODE_CA 的公钥
 *       bun scripts/mos-member.ts join-token           生成一次性加入令牌，持有它的机器领证时自动批准
 *       bun scripts/mos-member.ts watch [秒]            按版本号增量拉取，有变化就打印
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, hostname, platform } from "node:os";
import { resolve } from "node:path";
import { getNodeCredential, getRecord, listWorkers, openClient, putNodeCredential, putRecord, revokeNode, s3dfsHealth, serviceOrigin } from "../src/client.ts";
import { mosFetch } from "../src/tls-fetch.ts";
import { safeRetireNode } from "../src/retire.ts";
import { issueMemberTls } from "../src/enroll.ts";
import { systemNamespace } from "../src/namespace.ts";
import { caCertificate, loadOrCreateTlsKey, memberTlsHosts, readText, spkiBase64, tlsCertKey, tlsDays, tlsEnabled, tlsFiles, tlsNeedsRenewal, TLS_CA_KEY } from "../src/node-tls.ts";
import { clusterLayout } from "../src/cluster-config.ts";
import { auditMemberChange, auditMemberEvent, memberStore } from "../src/member-store.ts";
import { hostArch, hostOs } from "../src/place.ts";
import { hostCapacity, type Capacity } from "../src/resources.ts";
import { capToApproved, workerLabels } from "../src/task-placement.ts";
import {
  MemberConflictError,
  STATUS_LABEL,
  capacityText,
  changeMember,
  decideCapacity,
  decideJoin,
  decideStatus,
  hostFingerprint,
  pullMemberTable,
  readMemberTable,
  type Member,
  type MemberStatus,
  type MemberTable,
} from "../src/membership.ts";
import {
  caKeyFile,
  credentialDays,
  credentialLabels,
  issueNodeCredential,
  loadCa,
  loadOrCreateKey,
  needsRenewal,
  nodeAuthEnabled,
  nodeKeyFile,
  publicKeyOf,
  type NodeCredential,
} from "../src/node-credential.ts";
import { localNodeId } from "../src/node-identity.ts";
import { requireGrant } from "../src/grant.ts";

const root = resolve(import.meta.dir, "..");
const { env, namespace } = await openClient(root);
const store = memberStore(env);
const [command = "list", ...args] = process.argv.slice(2);
const self = localNodeId(env);
const actor = process.env.MOS_ACTOR || process.env.USER || "operator";
const authOn = nodeAuthEnabled(env);
const tlsOn = tlsEnabled(env);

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
  const cap = m.capacity ? `  核定 ${capacityText(m.capacity)}` : "";
  const drift = m.capacity && m.reportedCapacity && capacityText(m.capacity) !== capacityText(m.reportedCapacity)
    ? `（探测 ${capacityText(m.reportedCapacity)}）`
    : "";
  return `${m.id.padEnd(16)} ${STATUS_LABEL[m.status].padEnd(4)} ${m.hostname.padEnd(20)} rev ${String(m.rev).padEnd(5)} ${m.roles.join(",")}  ${addr}${cap}${drift}`;
}

function print(table: MemberTable): void {
  console.log(`成员表版本 ${table.version}，${table.members.length} 台。节点认证${authOn ? "已开启" : "未开启（凭证不校验）"}，传输${tlsOn ? "加密（双向 TLS）" : "明文"}`);
  if (env.MOS_SEEDS?.trim()) console.log(meshLine());
  for (const m of table.members) console.log(line(m));
}

function requireCa() {
  if (!authOn) throw new Error("节点认证未开启：先执行 mos-member ca，把公钥写进 MOS_NODE_CA。");
  const ca = loadCa(root, env);
  if (!ca) throw new Error(`本机没有集群 CA 私钥（${caKeyFile(root, env)}），要在持有 CA 的机器上执行。`);
  return ca;
}

/** 签发并交给 stardust；已有凭证还新鲜就不动。 */
async function issueFor(member: Member, force: boolean): Promise<"issued" | "fresh"> {
  if (!member.publicKey) throw new Error(`${member.id} 没有登记节点公钥：在那台机器上开启节点认证后重新 up。`);
  const ca = requireCa();
  const now = Date.now();
  const labels = credentialLabels(member);
  const current = await getNodeCredential<NodeCredential>(env, member.id);
  if (!force && !needsRenewal(current, member.publicKey, now, labels)) return "fresh";
  const credential = issueNodeCredential(ca, { nodeId: member.id, publicKey: member.publicKey, now, days: credentialDays(env), labels });
  await putNodeCredential(env, credential);
  await auditMemberEvent(env, {
    actor,
    node: self,
    action: "member.credential",
    id: member.id,
    detail: { expiresAt: new Date(credential.expiresAt).toISOString() },
  });
  return "issued";
}

/** 登记了 TLS 公钥的成员：证书缺了或快到期就签一张写进记录，领证口和 mos-mesh 从那里取。 */
async function issueTlsFor(member: Member): Promise<boolean> {
  if (!tlsOn || !member.tlsKey) return false;
  const ca = requireCa();
  const ns = systemNamespace(env);
  if (!(await getRecord(env, ns, TLS_CA_KEY))) await putRecord(env, ns, TLS_CA_KEY, caCertificate(ca));
  // 本机 up 时已经签过、服务正在用的证书，原样写进记录，不要另签一张把正在用的换掉。
  if (member.id === self) {
    const local = readText(tlsFiles(root, env).cert);
    const hosts = memberTlsHosts(member);
    if (local && !tlsNeedsRenewal(local, { nodeId: self, tlsKey: member.tlsKey, hosts, caPublicKey: env.MOS_NODE_CA!.trim(), now: Date.now() })) {
      const stored = await getRecord(env, ns, tlsCertKey(self));
      if (stored === local) return false;
      await putRecord(env, ns, tlsCertKey(self), local);
      await auditMemberEvent(env, { actor, node: self, action: "member.tls", id: member.id });
      return true;
    }
  }
  const issued = await issueMemberTls(
    {
      getText: (key) => getRecord(env, ns, key),
      putText: (key, body) => putRecord(env, ns, key, body),
      caPublicKey: env.MOS_NODE_CA!.trim(),
      days: tlsDays(env),
    },
    ca,
    member,
    Date.now(),
  );
  if (issued) await auditMemberEvent(env, { actor, node: self, action: "member.tls", id: member.id });
  return issued;
}

/** 组网进程写的状态：跟到了哪个版本、有没有要重启才生效的设置。 */
function meshLine(): string {
  try {
    const st = JSON.parse(readFileSync(resolve(root, "var/run/mesh.json"), "utf8")) as {
      version: number | null;
      restart: string[];
      error: string | null;
      at: number;
    };
    const age = Math.round((Date.now() - st.at) / 1000);
    if (age > 30) return `组网：mos-mesh ${age} 秒没更新状态，可能没在跑（见 var/log/mesh.log）`;
    const parts = [`组网：本机跟到版本 ${st.version ?? "无"}`];
    if (st.error) parts.push(`成员表读不到：${st.error}`);
    for (const reason of st.restart) parts.push(`需要重启：${reason}`);
    return parts.join("；");
  } catch {
    return "组网：本机没有 mos-mesh 状态（没在跑，或还没 up）";
  }
}

async function join(): Promise<void> {
  const { vars } = clusterLayout(env, self);
  const queuePort = env.STARDUST_QUEUE_PORT || "9750";
  const host = hostname();
  const publicKey = authOn ? publicKeyOf(loadOrCreateKey(nodeKeyFile(root, env))) : undefined;
  const tlsKey = tlsOn ? spkiBase64(loadOrCreateTlsKey(tlsFiles(root, env).key)) : undefined;
  // 没开节点认证时，能走到这里说明本机拿到了集群的共用令牌（单机、MOS_CLUSTER 或 MOS_SEEDS），直接在册。
  // 开了以后只有持有 CA 的机器自己批准自己，其余待批，由运维 approve。
  const approved = !authOn || loadCa(root, env) !== null;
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
      publicKey,
      tlsKey,
      platform: { os: hostOs(), arch: hostArch(), wasm: env.WASM === "1" },
      reportedCapacity: hostCapacity(process.env),
      extraLabels: (process.env.STARDUST_LABELS ?? "").split(",").map((l) => l.trim()).filter((l) => l && !l.startsWith("mos.")),
      ...(vars.MOS_ZONE ? { zone: vars.MOS_ZONE } : {}),
      ...(vars.MOS_RACK ? { rack: vars.MOS_RACK } : {}),
      approved,
      now: Date.now(),
    }),
  );
  await auditMemberChange(env, { actor, node: self, action: "member.join", change });
  const m = change.member!;
  console.log(change.changed ? `已登记 ${line(m)}（成员表版本 ${change.version}）` : `已在成员表里 ${line(m)}`);
  if (m.status === "pending") console.log(`${self} 待批：在持有集群 CA 的机器上执行 bun scripts/mos-member.ts approve ${self}`);
}

/** 本机凭证：本机持有 CA 且在册就自己签；否则只报告状态。 */
async function credential(): Promise<void> {
  if (!authOn) {
    console.log("节点认证未开启，不签发凭证。");
    return;
  }
  const table = await readMemberTable(store);
  const me = table.members.find((m) => m.id === self);
  if (!me) throw new Error(`${self} 不在成员表里，先 join。`);
  if (me.status !== "active" && me.status !== "draining") {
    console.log(`${self} 现在是${STATUS_LABEL[me.status]}，没有凭证的工人不会领取任务。`);
    return;
  }
  if (!loadCa(root, env)) {
    const current = await getNodeCredential<NodeCredential>(env, self);
    console.log(current ? `${self} 的凭证有效期到 ${new Date(current.expiresAt).toISOString()}` : `${self} 还没有凭证，等持有 CA 的机器 approve。`);
    return;
  }
  const result = await issueFor(me, false);
  console.log(result === "issued" ? `已给 ${self} 签发节点凭证` : `${self} 的节点凭证还有效`);
  if (await issueTlsFor(me)) console.log(`已把 ${self} 的 TLS 证书写进记录`);
}

async function renew(): Promise<void> {
  const table = await readMemberTable(store);
  let issued = 0;
  let tls = 0;
  for (const m of table.members) {
    if ((m.status !== "active" && m.status !== "draining") || !m.publicKey) continue;
    if ((await issueFor(m, false)) === "issued") {
      issued += 1;
      console.log(`重签 ${m.id}`);
    }
    if (await issueTlsFor(m)) {
      tls += 1;
      console.log(`重签 ${m.id} 的 TLS 证书（那台机器重新 up 后换上）`);
    }
  }
  console.log(`重签了 ${issued} 台的凭证${tlsOn ? `、${tls} 台的 TLS 证书` : ""}`);
}

const STATUS_COMMANDS: Record<string, MemberStatus> = {
  approve: "active",
  activate: "active",
  drain: "draining",
  retire: "retired",
};

async function setStatus(id: string | undefined, to: MemberStatus): Promise<void> {
  if (!id) throw new Error(`用法：mos-member ${command} <编号>`);
  if (command === "approve" && authOn) requireCa();
  const change = await changeMember(store, id, (cur) => decideStatus(cur, id, to));
  await auditMemberChange(env, { actor, node: self, action: `member.${command}`, change });
  console.log(change.changed ? `${id} 改为${STATUS_LABEL[to]}（成员表版本 ${change.version}）` : `${id} 已经是${STATUS_LABEL[to]}`);
  if (!authOn) return;
  if (command === "approve" && change.member) {
    const result = await issueFor(change.member, change.changed);
    console.log(result === "issued" ? `已给 ${id} 签发节点凭证` : `${id} 的节点凭证还有效`);
    if (await issueTlsFor(change.member)) console.log(`已给 ${id} 签 TLS 证书，那台机器在等的话会自己取走`);
  }
  if (to === "retired") {
    const at = Date.now();
    await revokeNode(env, id, at);
    await auditMemberEvent(env, { actor, node: self, action: "member.revoke", id, detail: { revokedAt: new Date(at).toISOString() } });
    console.log(`已吊销 ${id} 的节点凭证，10 秒内各队列拒绝它领取`);
  }
}

function parseCapacityArgs(rest: string[]): Partial<Capacity> | "accept" {
  if (rest[0] === "accept") return "accept";
  const out: Partial<Capacity> = {};
  for (const arg of rest) {
    const m = /^(cpu|memoryMiB|gpu)=(\d+)$/.exec(arg);
    if (!m) throw new Error(`看不懂 ${arg}：写 accept，或 cpu=N memoryMiB=N gpu=N`);
    out[m[1] as keyof Capacity] = Number(m[2]);
  }
  if (!Object.keys(out).length) throw new Error("用法：mos-member capacity <编号> accept|cpu=N memoryMiB=N gpu=N");
  return out;
}

async function capacity(id: string | undefined, rest: string[]): Promise<void> {
  if (!id) throw new Error("用法：mos-member capacity <编号> accept|cpu=N memoryMiB=N gpu=N");
  const to = parseCapacityArgs(rest);
  const change = await changeMember(store, id, (cur) => decideCapacity(cur, id, to));
  const m = change.member!;
  if (!change.changed) {
    console.log(`${id} 的核定容量已经是 ${capacityText(m.capacity)}`);
    return;
  }
  await auditMemberEvent(env, {
    actor,
    node: self,
    action: "member.capacity",
    id,
    detail: { from: capacityText(change.previous?.capacity), to: capacityText(m.capacity), version: change.version },
  });
  console.log(`${id} 核定容量改为 ${capacityText(m.capacity)}（成员表版本 ${change.version}）。那台机器重新 up 后按新值声明标签。`);
  if (authOn && m.publicKey && (m.status === "active" || m.status === "draining")) {
    if (loadCa(root, env)) {
      await issueFor(m, true);
      console.log(`已按新容量给 ${id} 重签节点凭证`);
    } else {
      console.log(`本机没有集群 CA，到持有 CA 的机器上执行 mos-member renew，凭证才按新容量限制领取。`);
    }
  }
}

/** 本机工人该声明的标签：探测值按核定值压低。成员表读不到时按探测值，派发和凭证仍会按核定值拦。 */
async function labels(): Promise<void> {
  let approved: Capacity | undefined;
  try {
    approved = (await readMemberTable(store)).members.find((m) => m.id === self)?.capacity;
  } catch {
    approved = undefined;
  }
  const node = capToApproved(
    { id: self, os: hostOs(), arch: hostArch(), wasm: env.WASM === "1", capacity: hostCapacity(process.env) },
    approved,
  );
  console.log(workerLabels(node).join(","));
}

function randomToken(): string {
  return randomBytes(18).toString("base64url");
}

function ca(): void {
  const file = caKeyFile(root, env);
  const key = loadOrCreateKey(file);
  console.log(`集群 CA 私钥：${file}（只放在批准节点的那台机器上，备份好）`);
  console.log(`把下面这一行写进每台机器的 config/system.local.env，然后重新 up：`);
  console.log(`MOS_NODE_CA=${publicKeyOf(key)}`);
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
  const opsCommands = new Set(["approve", "drain", "activate", "retire", "safe-retire", "capacity", "renew"]);
  if (opsCommands.has(command)) {
    await requireGrant(env, {
      subject: env.MOS_CALLER?.trim() || actor,
      namespace,
      need: "ops",
    });
  }
  if (command === "list") {
    const table = await readMemberTable(store);
    if (args.includes("--json")) console.log(JSON.stringify(table, null, 2));
    else print(table);
  } else if (command === "join") {
    await join();
  } else if (command === "credential") {
    await credential();
  } else if (command === "capacity") {
    await capacity(args[0], args.slice(1));
  } else if (command === "labels") {
    await labels();
  } else if (command === "renew") {
    await renew();
  } else if (command === "join-token") {
    requireCa();
    const token = randomToken();
    const hash = createHash("sha256").update(token).digest("hex");
    mkdirSync(resolve(root, "var/run"), { recursive: true });
    writeFileSync(resolve(root, "var/run/join-token.hash"), hash);
    console.log("把下面这一行写进要加入的机器的 config/system.local.env，然后 up。用过一次后重新 join-token 作废旧的。");
    console.log(`MOS_JOIN_TOKEN=${token}`);
  } else if (command === "ca") {
    ca();
  } else if (command === "safe-retire") {
    const id = args.find((a) => !a.startsWith("-"));
    if (!id) throw new Error("用法：mos-member safe-retire <编号> [--force]");
    const force = args.includes("--force");
    const token = env.STARDUST_TOKEN ?? "";
    const report = await safeRetireNode(
      id,
      {
        drainWorker: async (nodeId) => {
          const res = await mosFetch(env, `${serviceOrigin(env, "stardust")}/v1/workers/${encodeURIComponent(nodeId)}/drain`, {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify({ drain: true }),
          });
          if (!res.ok) throw new Error(await res.text());
        },
        markDraining: async (nodeId) => {
          const change = await changeMember(store, nodeId, (cur) => decideStatus(cur, nodeId, "draining"));
          await auditMemberChange(env, { actor, node: self, action: "member.drain", change });
        },
        activeJobs: async (nodeId) => {
          const workers = await listWorkers(env);
          return workers.find((w) => w.id === nodeId)?.active ?? 0;
        },
        checkStorageHealth: async () => {
          const health = await s3dfsHealth(env);
          return { ok: health.ok, reason: health.ok ? undefined : "s3dfs 存储未就绪或存在副本告警" };
        },
        revokeCredential: async (nodeId) => {
          if (!authOn) return;
          const at = Date.now();
          await revokeNode(env, nodeId, at);
          await auditMemberEvent(env, { actor, node: self, action: "member.revoke", id: nodeId, detail: { revokedAt: new Date(at).toISOString() } });
        },
        markRetired: async (nodeId) => {
          const change = await changeMember(store, nodeId, (cur) => decideStatus(cur, nodeId, "retired"));
          await auditMemberChange(env, { actor, node: self, action: "member.retire", change });
        },
        saveProgress: async (r) => {
          await putRecord(env, systemNamespace(env), `retire/${id}`, JSON.stringify(r));
        },
      },
      { force },
    );
    for (const s of report.steps) {
      console.log(`[${s.ok ? "OK" : "BLOCK"}] ${s.step}: ${s.detail ?? ""}`);
    }
    if (!report.completed) {
      console.error(report.blockedReason ?? "安全退役未完成。");
      process.exit(2);
    }
    console.log(`${id} 安全退役完成。`);
  } else if (command in STATUS_COMMANDS) {
    await setStatus(args[0], STATUS_COMMANDS[command]);
  } else if (command === "watch") {
    await watch(Number(args[0] ?? 2));
  } else {
    throw new Error(`不认识的命令 ${command}。可用：list、join、credential、approve、drain、activate、retire、safe-retire、capacity、labels、renew、ca、join-token、watch`);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(err instanceof MemberConflictError ? 3 : 1);
}
