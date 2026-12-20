/**
 * 多机拉起配置，三种模式：
 * - 单机：没有 MOS_CLUSTER 和 MOS_SEEDS，沿用旧的 node-1 / index1 / block1 编号，
 *   因为 s3dfs 的对象定位里记着块节点编号。
 * - 固定成员：每台机器用同一份 MOS_CLUSTER（`编号@地址[/故障域]`，含本机）。
 * - 组网：只配种子 MOS_SEEDS 和本机广播地址 MOS_ADVERTISE_HOST，对端从种子上的成员表推出，
 *   之后成员变化由 mos-mesh 跟进，不用改别的机器。
 */
import type { Member as TableMember } from "./membership.ts";
import { localNodeId } from "./node-identity.ts";
import { mosScheme } from "./tls-fetch.ts";

export type Member = { id: string; host: string; zone: string };
type Env = Record<string, string | undefined>;

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const LOOPBACK = /^(127\.|0\.0\.0\.0$|localhost$|::1$|\[::1\]$)/i;

export function parseCluster(raw: string): Member[] {
  const members: Member[] = [];
  for (const part of raw.split(",").map((item) => item.trim()).filter(Boolean)) {
    const match = /^([^@/\s]+)@([^@/\s:]+)(?:\/([^@/\s]+))?$/.exec(part);
    if (!match || !ID.test(match[1]) || (match[3] && !ID.test(match[3]))) {
      throw new Error(`MOS_CLUSTER 里的 ${JSON.stringify(part)} 要写成 编号@地址 或 编号@地址/故障域。`);
    }
    const [, id, host, zone] = match;
    if (LOOPBACK.test(host)) throw new Error(`MOS_CLUSTER 里 ${id} 的地址 ${host} 是回环地址，别的机器连不上。`);
    if (members.some((m) => m.id === id)) throw new Error(`MOS_CLUSTER 里编号 ${id} 重复。`);
    if (members.some((m) => m.host === host)) throw new Error(`MOS_CLUSTER 里地址 ${host} 重复。`);
    members.push({ id, host, zone: zone ?? id });
  }
  return members;
}

function port(env: Env, key: string, fallback: string): string {
  return env[key] || fallback;
}

/** MOS_SEEDS：种子机器的记录地址 `主机[:端口]`，端口默认本机 RECORD_PORT。 */
export function parseSeeds(raw: string | undefined, recordPort: string): string[] {
  const seeds: string[] = [];
  for (const part of (raw ?? "").split(",").map((item) => item.trim()).filter(Boolean)) {
    const match = /^([A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\])(?::(\d{1,5}))?$/.exec(part);
    if (!match) throw new Error(`MOS_SEEDS 里的 ${JSON.stringify(part)} 要写成 主机 或 主机:端口。`);
    const seed = `${match[1]}:${match[2] ?? recordPort}`;
    if (!seeds.includes(seed)) seeds.push(seed);
  }
  return seeds;
}

/** 队列对端：在册和排空中、登记了队列地址的成员。待批和已退役的不持有队列。 */
export function queuePeerList(members: TableMember[], scheme: "http" | "https" = "http"): string {
  return members
    .filter((m) => (m.status === "active" || m.status === "draining") && m.roles.includes("queue") && m.addresses.queue)
    .map((m) => `${m.id}=${scheme}://${m.addresses.queue}`)
    .sort()
    .join(",");
}

function unique(items: Array<string | undefined>): string[] {
  return [...new Set(items.filter((item): item is string => Boolean(item)))];
}

export function clusterLayout(
  env: Env,
  nodeId = localNodeId(env),
  known: TableMember[] = [],
): { mode: "single" | "cluster" | "mesh"; vars: Record<string, string> } {
  const recordPort = port(env, "RECORD_PORT", "9820");
  const apiPort = port(env, "S3DFS_API_PORT", "9000");
  const indexPort = port(env, "S3DFS_INDEX_PORT", "9800");
  const blockPort = port(env, "S3DFS_BLOCK_PORT", "9100");
  const queuePort = port(env, "STARDUST_QUEUE_PORT", "9750");
  const scheme = mosScheme(env);
  const raw = env.MOS_CLUSTER?.trim();
  if (env.MOS_SEEDS?.trim()) {
    if (raw) throw new Error("MOS_CLUSTER 和 MOS_SEEDS 只能配一个：固定成员用前者，自动组网用后者。");
    return meshLayout(env, nodeId, known, { recordPort, apiPort, indexPort, blockPort, queuePort }, scheme);
  }

  if (!raw) {
    const peers = env.MOS_PEERS?.trim() ?? "";
    const replicas = peers ? "3" : "1";
    const queueSelf = `${nodeId}=${env.MOS_QUEUE_ADVERTISE || `${scheme}://127.0.0.1:${queuePort}`}`;
    return {
      mode: "single",
      vars: {
        MOS_SELF_HOST: "127.0.0.1",
        MOS_REC_NODE_ID: "node-1",
        MOS_REC_ADVERTISE: `127.0.0.1:${recordPort}`,
        MOS_REC_PEERS: peers,
        MOS_REC_REPLICAS: replicas,
        MOS_IDX_NODE_ID: "index1",
        MOS_IDX_ADVERTISE: `127.0.0.1:${indexPort}`,
        MOS_IDX_PEERS: "",
        MOS_IDX_REPLICAS: "1",
        MOS_INDEX_URLS: `${scheme}://127.0.0.1:${indexPort}`,
        MOS_BLOCK_NODE_ID: "block1",
        MOS_BLOCK_ADVERTISE: `127.0.0.1:${blockPort}`,
        MOS_BLOCK_NODES: `block1=127.0.0.1:${blockPort}`,
        MOS_DATA_REPLICAS: replicas,
        MOS_STRICT_LAYOUT: "0",
        MOS_QUEUE_BIND: env.STARDUST_QUEUE_HOST || "127.0.0.1",
        MOS_QUEUE_PEER_LIST: [queueSelf, env.MOS_QUEUE_PEERS?.trim()].filter(Boolean).join(","),
      },
    };
  }

  for (const legacy of ["MOS_PEERS", "MOS_QUEUE_PEERS", "MOS_QUEUE_ADVERTISE"]) {
    if (env[legacy]?.trim()) throw new Error(`配了 MOS_CLUSTER 就不要再配 ${legacy}，对端由 MOS_CLUSTER 推出。`);
  }
  if (!env.S3DFS_ACCESS_KEY?.trim() || !env.S3DFS_SECRET_KEY?.trim()) {
    throw new Error("多机要设置 S3DFS_ACCESS_KEY 和 S3DFS_SECRET_KEY：s3dfs 严格布局下不接受匿名读写。");
  }
  const members = parseCluster(raw);
  const self = members.find((m) => m.id === nodeId);
  if (!self) throw new Error(`本机编号 ${nodeId} 不在 MOS_CLUSTER 里。请检查 MOS_NODE_ID 或主机名。`);
  const others = members.filter((m) => m !== self);
  const replicas = String(Math.min(3, members.length));
  return {
    mode: "cluster",
    vars: {
      MOS_SELF_HOST: self.host,
      MOS_REC_NODE_ID: self.id,
      MOS_REC_ADVERTISE: `${self.host}:${recordPort}`,
      MOS_REC_PEERS: others.map((m) => `${m.host}:${recordPort}`).join(","),
      MOS_REC_REPLICAS: replicas,
      MOS_IDX_NODE_ID: `${self.id}-index`,
      MOS_IDX_ADVERTISE: `${self.host}:${indexPort}`,
      MOS_IDX_PEERS: others.map((m) => `${m.host}:${indexPort}`).join(","),
      MOS_IDX_REPLICAS: replicas,
      MOS_INDEX_URLS: `${scheme}://${self.host}:${indexPort}`,
      MOS_BLOCK_NODE_ID: self.id,
      MOS_BLOCK_ADVERTISE: `${self.host}:${blockPort}`,
      MOS_BLOCK_NODES: members.map((m) => `${m.id}=${m.host}:${blockPort}@${m.zone}`).join(","),
      MOS_DATA_REPLICAS: replicas,
      MOS_STRICT_LAYOUT: "1",
      MOS_QUEUE_BIND: self.host,
      MOS_QUEUE_PEER_LIST: members.map((m) => `${m.id}=${scheme}://${m.host}:${queuePort}`).join(","),
      MOS_TASK_S3_BASE: env.MOS_TASK_S3_BASE?.trim() || `${scheme}://${self.host}:${apiPort}`,
    },
  };
}

function meshLayout(
  env: Env,
  nodeId: string,
  known: TableMember[],
  ports: { recordPort: string; apiPort: string; indexPort: string; blockPort: string; queuePort: string },
  scheme: "http" | "https",
): { mode: "mesh"; vars: Record<string, string> } {
  for (const legacy of ["MOS_PEERS", "MOS_QUEUE_PEERS", "MOS_QUEUE_ADVERTISE"]) {
    if (env[legacy]?.trim()) throw new Error(`配了 MOS_SEEDS 就不要再配 ${legacy}，对端由成员表推出。`);
  }
  if (!env.S3DFS_ACCESS_KEY?.trim() || !env.S3DFS_SECRET_KEY?.trim()) {
    throw new Error("多机要设置 S3DFS_ACCESS_KEY 和 S3DFS_SECRET_KEY：s3dfs 严格布局下不接受匿名读写。");
  }
  const host = env.MOS_ADVERTISE_HOST?.trim();
  if (!host) throw new Error("配了 MOS_SEEDS 就要配 MOS_ADVERTISE_HOST：本机让别的机器连的地址。");
  // 一台机器上起几份做演练时可以用回环地址，要显式打开。
  if (LOOPBACK.test(host) && env.MOS_ALLOW_LOOPBACK !== "1") {
    throw new Error(`MOS_ADVERTISE_HOST=${host} 是回环地址，别的机器连不上。`);
  }
  const zone = env.MOS_ZONE?.trim() || nodeId;
  if (!ID.test(zone)) throw new Error(`MOS_ZONE=${zone} 只能用字母、数字、点、横线和下划线。`);
  const seeds = parseSeeds(env.MOS_SEEDS, ports.recordPort);
  const record = `${host}:${ports.recordPort}`;
  const index = `${host}:${ports.indexPort}`;
  const block = `${host}:${ports.blockPort}`;
  const queue = `${host}:${ports.queuePort}`;
  const others = known.filter((m) => m.id !== nodeId && m.status !== "retired");
  const zones = new Set([zone, ...others.map((m) => m.zone ?? m.id)]);
  const self: TableMember = {
    id: nodeId,
    hostFingerprint: "",
    hostname: "",
    addresses: { record, index, block, queue },
    roles: ["queue"],
    version: "",
    joinedAt: 0,
    status: "active",
    updatedAt: 0,
    rev: 0,
  };
  return {
    mode: "mesh",
    vars: {
      MOS_SELF_HOST: host,
      MOS_ZONE: zone,
      MOS_REC_NODE_ID: nodeId,
      MOS_REC_ADVERTISE: record,
      // dleveldb 是 Chord 环，连上任意一台就能学到其余的；副本数按实际机器数收缩。
      MOS_REC_PEERS: unique([...others.map((m) => m.addresses.record), ...seeds]).filter((a) => a !== record).join(","),
      MOS_REC_REPLICAS: "3",
      MOS_IDX_NODE_ID: `${nodeId}-index`,
      MOS_IDX_ADVERTISE: index,
      MOS_IDX_PEERS: unique(others.map((m) => m.addresses.index)).filter((a) => a !== index).join(","),
      MOS_IDX_REPLICAS: "3",
      MOS_INDEX_URLS: `${scheme}://${index}`,
      MOS_BLOCK_NODE_ID: nodeId,
      MOS_BLOCK_ADVERTISE: block,
      // 块节点表只是起点：s3dfs 每轮健康检查都从共用的索引里读回全部块节点。
      MOS_BLOCK_NODES: [`${nodeId}=${block}@${zone}`, ...others.filter((m) => m.addresses.block).map((m) => `${m.id}=${m.addresses.block}@${m.zone ?? m.id}`)].join(","),
      MOS_DATA_REPLICAS: "3",
      // 故障域不到 3 个时严格布局会拒绝写入；够了以后要重启这台才会打开，mos-mesh 会提示。
      MOS_STRICT_LAYOUT: zones.size >= 3 ? "1" : "0",
      MOS_QUEUE_BIND: host,
      MOS_QUEUE_PEER_LIST: queuePeerList([self, ...others], scheme),
      MOS_TASK_S3_BASE: env.MOS_TASK_S3_BASE?.trim() || `${scheme}://${host}:${ports.apiPort}`,
      MOS_SEED_LIST: seeds.join(","),
    },
  };
}

/** 客户端读配置时补上本机集群地址：多机时记录和索引不在 127.0.0.1 上监听。 */
export function withClusterDefaults<T extends Env>(env: T): T {
  if (!env.MOS_CLUSTER?.trim() && !env.MOS_SEEDS?.trim()) return env;
  const { vars } = clusterLayout(env);
  return {
    ...env,
    RECORD_HOST: env.RECORD_HOST || vars.MOS_SELF_HOST,
    S3DFS_INDEX_HOST: env.S3DFS_INDEX_HOST || vars.MOS_SELF_HOST,
    MOS_TASK_S3_BASE: env.MOS_TASK_S3_BASE || vars.MOS_TASK_S3_BASE,
  };
}
