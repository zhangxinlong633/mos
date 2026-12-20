/**
 * 传输加密（MOS_TLS=1）的本机证书。
 * 用法：bun scripts/mos-tls.ts ensure      up.sh 在拉起服务前调用：证书缺了或快到期就领一张
 *       bun scripts/mos-tls.ts probe <地址> 带本机证书请求一次，打印响应正文；状态不是 2xx 时退出码 2
 *
 * ensure 的来路：本机持有集群 CA 就自己签；否则到种子机器的领证口登记，等持有 CA 的机器 approve 后取回。
 * 拿到的证书核对过是 MOS_NODE_CA 签的、公钥是本机的，才写进 var/node。
 */
import { arch, hostname, platform } from "node:os";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { clusterLayout, parseCluster, parseSeeds } from "../src/cluster-config.ts";
import { enrollPort, signEnroll, type EnrollRequest } from "../src/enroll.ts";
import { hostFingerprint } from "../src/membership.ts";
import { knownSeeds } from "../src/mesh.ts";
import { loadSystemEnv } from "../src/namespace.ts";
import { loadCa, loadOrCreateKey, nodeKeyFile, publicKeyOf } from "../src/node-credential.ts";
import { localNodeId } from "../src/node-identity.ts";
import {
  caCertificate,
  checkCaCertificate,
  issueTlsCertificate,
  loadOrCreateTlsKey,
  memberTlsHosts,
  readText,
  spkiBase64,
  tlsDays,
  tlsEnabled,
  tlsFiles,
  tlsNeedsRenewal,
  writePublic,
} from "../src/node-tls.ts";
import { mosFetch } from "../src/tls-fetch.ts";

const root = resolve(import.meta.dir, "..");
const env = await loadSystemEnv(root);
const [command = "ensure", ...args] = process.argv.slice(2);
const say = (line: string) => console.error(line);

function machineId(): string {
  try {
    return readFileSync("/etc/machine-id", "utf8").trim();
  } catch {
    // 不是 Linux。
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

async function ensure(): Promise<void> {
  if (!tlsEnabled(env)) return;
  const caPublicKey = env.MOS_NODE_CA?.trim();
  if (!caPublicKey) throw new Error("MOS_TLS=1 要先开启节点认证：TLS 证书由 MOS_NODE_CA 那把集群 CA 签发。");
  const self = localNodeId(env);
  const files = tlsFiles(root, env);
  const tlsKey = spkiBase64(loadOrCreateTlsKey(files.key));
  const { mode, vars } = clusterLayout(env, self);
  const addresses = {
    record: vars.MOS_REC_ADVERTISE,
    index: vars.MOS_IDX_ADVERTISE,
    block: vars.MOS_BLOCK_ADVERTISE,
    queue: `${vars.MOS_QUEUE_BIND}:${env.STARDUST_QUEUE_PORT || "9750"}`,
  };
  const hosts = memberTlsHosts({ addresses });
  const now = Date.now();
  const caPem = readText(files.ca);
  const current = readText(files.cert);
  if (caPem && checkCaCertificate(caPem, caPublicKey) && !tlsNeedsRenewal(current, { nodeId: self, tlsKey, hosts, caPublicKey, now })) {
    say(`TLS 证书还有效（${files.cert}）`);
    return;
  }
  const ca = loadCa(root, env);
  if (ca) {
    writePublic(files.ca, caCertificate(ca));
    writePublic(files.cert, issueTlsCertificate(ca, { nodeId: self, tlsKey, hosts, now, days: tlsDays(env) }));
    say(`本机持有集群 CA，自己签了 TLS 证书（${hosts.join(" ")}）`);
    return;
  }
  if (mode === "single") {
    throw new Error("单机要开 MOS_TLS，本机必须持有集群 CA：先 mos-member ca，再 up。");
  }
  const nodeKey = loadOrCreateKey(nodeKeyFile(root, env));
  const request = (): EnrollRequest => ({
    id: self,
    publicKey: publicKeyOf(nodeKey),
    tlsKey,
    join: {
      hostFingerprint: hostFingerprint({ hostname: hostname(), os: platform(), arch: arch(), machineId: machineId() }),
      hostname: hostname(),
      addresses,
      roles: ["record", "index", "block", "queue", "worker"],
      version: gitVersion(),
      ...(vars.MOS_ZONE ? { zone: vars.MOS_ZONE } : {}),
    },
    at: Date.now(),
  });
  const selfRecord = vars.MOS_REC_ADVERTISE;
  const recordPort = env.RECORD_PORT || "9820";
  const seedHosts = mode === "cluster"
    ? parseCluster(env.MOS_CLUSTER || "").map((member) => `${member.host}:${recordPort}`)
    : [...parseSeeds(env.MOS_SEEDS, recordPort), ...knownSeeds(resolve(root, "var/mesh/seeds.json"))];
  const seeds = [...new Set(seedHosts)]
    .filter((seed) => seed !== selfRecord)
    .map((seed) => {
      const cut = seed.lastIndexOf(":");
      return `http://${seed.slice(0, cut)}:${enrollPort(env, seed.slice(cut + 1))}`;
    });
  if (!seeds.length) throw new Error("本机没有集群 CA，也没有别的机器可以领证。");
  const waitSec = Math.max(10, Number(env.MOS_ENROLL_WAIT_SEC) || 600);
  const deadline = Date.now() + waitSec * 1000;
  let told = "";
  for (;;) {
    for (const base of seeds) {
      try {
        const caRes = await fetch(`${base}/ca`, { signal: AbortSignal.timeout(3000) });
        const gotCa = caRes.ok ? await caRes.text() : "";
        if (!checkCaCertificate(gotCa, caPublicKey)) throw new Error(caRes.ok ? "给的 CA 证书不是 MOS_NODE_CA 签的" : `CA 证书 ${caRes.status}`);
        const joinRes = await fetch(`${base}/join`, {
          method: "POST",
          body: JSON.stringify({ ...signEnroll(nodeKey, request()), ...(env.MOS_JOIN_TOKEN?.trim() ? { token: env.MOS_JOIN_TOKEN.trim() } : {}) }),
          signal: AbortSignal.timeout(5000),
        });
        if (!joinRes.ok) throw new Error(`登记被拒：${joinRes.status} ${await joinRes.text()}`);
        const { status } = (await joinRes.json()) as { status: string };
        const certRes = await fetch(`${base}/cert/${self}`, { signal: AbortSignal.timeout(3000) });
        const cert = certRes.ok ? await certRes.text() : null;
        if (cert && !tlsNeedsRenewal(cert, { nodeId: self, tlsKey, hosts, caPublicKey, now: Date.now() })) {
          writePublic(files.ca, gotCa);
          writePublic(files.cert, cert);
          say(`从 ${base} 领到 TLS 证书（${hosts.join(" ")}）`);
          return;
        }
        const note = status === "pending"
          ? `${self} 待批：在持有集群 CA 的机器上执行 bun scripts/mos-member.ts approve ${self}`
          : `${self} 已${status === "active" ? "在册" : status}，等持有 CA 的机器签证书（那台机器上执行 bun scripts/mos-member.ts renew）`;
        if (note !== told) say(note);
        told = note;
        break;
      } catch (err) {
        const note = `${base}：${err instanceof Error ? err.message : err}`;
        if (note !== told) say(note);
        told = note;
      }
    }
    if (Date.now() > deadline) throw new Error(`等了 ${waitSec} 秒没领到 TLS 证书（MOS_ENROLL_WAIT_SEC 可以调长）。`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function probe(url: string | undefined): Promise<void> {
  if (!url) throw new Error("用法：mos-tls probe <地址>");
  const res = await mosFetch(env, url, { signal: AbortSignal.timeout(3000) });
  process.stdout.write(await res.text());
  if (!res.ok) process.exit(2);
}

try {
  if (command === "ensure") {
    await ensure();
    if (tlsEnabled(env)) {
      const files = tlsFiles(root, env);
      const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
      console.log(`MOS_TLS_CERT=${quote(files.cert)}\nMOS_TLS_KEY=${quote(files.key)}\nMOS_TLS_CA=${quote(files.ca)}`);
    }
  }
  else if (command === "probe") await probe(args[0]);
  else throw new Error(`不认识的命令 ${command}。可用：ensure、probe`);
} catch (err) {
  say(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
