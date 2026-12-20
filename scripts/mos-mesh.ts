/**
 * 组网常驻进程（up.sh 在 MOS_SEEDS 模式下拉起）：按版本号增量拉成员表，
 * 队列对端变了就改写 STARDUST_QUEUE_PEERS_FILE，stardust 下一轮重读时热切换。
 * 开了传输加密（MOS_TLS=1）时还开领证口，替还没有证书的新机器登记，并把记录里续过的本机证书取回来。
 * 状态写在 var/run/mesh.json，mos-member list 会显示。
 */
import { X509Certificate } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { getRecord, openClient, putRecord } from "../src/client.ts";
import { enrollHandler, enrollPort } from "../src/enroll.ts";
import { memberStore } from "../src/member-store.ts";
import { pullMemberTable, type MemberTable } from "../src/membership.ts";
import { restartNeeded, saveKnownSeeds, writeQueuePeers } from "../src/mesh.ts";
import { systemNamespace } from "../src/namespace.ts";
import { loadCa } from "../src/node-credential.ts";
import { localNodeId } from "../src/node-identity.ts";
import { checkCaCertificate, readText, tlsCertKey, tlsDays, tlsEnabled, tlsFiles, writePublic } from "../src/node-tls.ts";
import { mosScheme } from "../src/tls-fetch.ts";

const root = resolve(import.meta.dir, "..");
const { env } = await openClient(root);
const peersFile = process.env.STARDUST_QUEUE_PEERS_FILE || resolve(root, "var/run/queue-peers");
const statusFile = resolve(root, "var/run/mesh.json");
const seedsFile = resolve(root, "var/mesh/seeds.json");
const pollMs = Math.max(500, Number(process.env.MOS_MESH_POLL_MS) || 2000);
const store = memberStore(env);
const ns = systemNamespace(env);
const self = localNodeId(env);
const tlsOn = tlsEnabled(env);
let table: MemberTable | null = null;
let lastError = "";
let restart: string[] = [];
let certPending = false;
let certCheckedAt = 0;

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

if (tlsOn) {
  const port = enrollPort(env);
  const hostname = env.MOS_ADVERTISE_HOST?.trim() || "127.0.0.1";
  Bun.serve({
    port,
    hostname,
    fetch: enrollHandler({
      store,
      getText: (key) => getRecord(env, ns, key),
      putText: (key, body) => putRecord(env, ns, key, body),
      ca: loadCa(root, env),
      caPublicKey: env.MOS_NODE_CA?.trim() ?? "",
      days: tlsDays(env),
      joinTokenHash: () => {
        try {
          return readFileSync(resolve(root, "var/run/join-token.hash"), "utf8").trim() || null;
        } catch {
          return env.MOS_JOIN_TOKEN_HASH?.trim() || null;
        }
      },
      log,
    }),
  });
  log(`领证口 http://${hostname}:${port}（只给公开的证书，登记要节点签名）`);
}

/** 持有 CA 的机器 renew 以后，新证书在记录里；取回来放好，服务重启后换上。 */
async function refreshOwnCert(): Promise<void> {
  if (!tlsOn || Date.now() - certCheckedAt < 60_000) return;
  certCheckedAt = Date.now();
  const files = tlsFiles(root, env);
  const stored = await getRecord(env, ns, tlsCertKey(self));
  if (!stored || stored === readText(files.cert)) return;
  const next = new X509Certificate(stored);
  const ca = readText(files.ca);
  const local = readText(files.cert);
  if (!ca || !checkCaCertificate(ca, env.MOS_NODE_CA ?? "") || !next.verify(new X509Certificate(ca).publicKey)) return;
  if (local && Date.parse(new X509Certificate(local).validTo) >= Date.parse(next.validTo)) return;
  writePublic(files.cert, stored);
  certPending = true;
  log(`记录里有续过的 TLS 证书，已换到 ${files.cert}，有效期到 ${next.validTo}；各服务重启后才用新证书`);
}

async function tick(): Promise<void> {
  try {
    const before = table?.version ?? -1;
    table = await pullMemberTable(store, table);
    if (lastError) log("成员表恢复可读");
    lastError = "";
    if (table.version !== before) {
      saveKnownSeeds(seedsFile, table.members);
      const changed = writeQueuePeers(peersFile, table.members, mosScheme(env));
      if (changed) log(`成员表版本 ${table.version}，队列对端改为 ${changed}`);
      const next = restartNeeded(env, table.members);
      if (next.join() !== restart.join()) for (const reason of next) log(`需要重启：${reason}`);
      restart = next;
    }
    await refreshOwnCert();
    await autoRenew();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message !== lastError) log(`成员表读不到，队列对端保持原样：${message}`);
    lastError = message;
  }
  const reasons = certPending ? [...restart, "TLS 证书已续，重启后换上"] : restart;
  writeFileSync(
    statusFile,
    JSON.stringify({ version: table?.version ?? null, peersFile, restart: reasons, tls: tlsOn, error: lastError || null, at: Date.now() }),
  );
}

let renewedAt = 0;
/** 持有 CA 的机器自己续签快过期的凭证和证书，不用人定时执行 renew。 */
async function autoRenew(): Promise<void> {
  if (!loadCa(root, env) || Date.now() - renewedAt < 10 * 60_000) return;
  renewedAt = Date.now();
  const { spawnSync } = await import("node:child_process");
  const out = spawnSync("bun", ["scripts/mos-member.ts", "renew"], { cwd: root, encoding: "utf8", env: process.env });
  if (out.status === 0 && /重签了 [1-9]/.test(out.stdout)) log(out.stdout.trim().split("\n").pop() || "已续签");
}

await tick();
setInterval(() => void tick(), pollMs);
