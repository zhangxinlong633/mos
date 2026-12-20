/**
 * 多机拉起配置。每台机器用同一份 MOS_CLUSTER（`编号@地址[/故障域]`，含本机），
 * 只靠本机节点编号区分自己，各组件的对端、广播地址、块节点和副本数都由它推出。
 * 没有 MOS_CLUSTER 时保持单机原样，沿用旧的 node-1 / index1 / block1 编号，
 * 因为 s3dfs 的对象定位里记着块节点编号。
 */
import { localNodeId } from "./node-identity.ts";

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

export function clusterLayout(env: Env, nodeId = localNodeId(env)): { mode: "single" | "cluster"; vars: Record<string, string> } {
  const recordPort = port(env, "RECORD_PORT", "9820");
  const apiPort = port(env, "S3DFS_API_PORT", "9000");
  const indexPort = port(env, "S3DFS_INDEX_PORT", "9800");
  const blockPort = port(env, "S3DFS_BLOCK_PORT", "9100");
  const queuePort = port(env, "STARDUST_QUEUE_PORT", "9750");
  const raw = env.MOS_CLUSTER?.trim();

  if (!raw) {
    const peers = env.MOS_PEERS?.trim() ?? "";
    const replicas = peers ? "3" : "1";
    const queueSelf = `${nodeId}=${env.MOS_QUEUE_ADVERTISE || `http://127.0.0.1:${queuePort}`}`;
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
        MOS_INDEX_URLS: `http://127.0.0.1:${indexPort}`,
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
      MOS_INDEX_URLS: `http://${self.host}:${indexPort}`,
      MOS_BLOCK_NODE_ID: self.id,
      MOS_BLOCK_ADVERTISE: `${self.host}:${blockPort}`,
      MOS_BLOCK_NODES: members.map((m) => `${m.id}=${m.host}:${blockPort}@${m.zone}`).join(","),
      MOS_DATA_REPLICAS: replicas,
      MOS_STRICT_LAYOUT: "1",
      MOS_QUEUE_BIND: self.host,
      MOS_QUEUE_PEER_LIST: members.map((m) => `${m.id}=http://${m.host}:${queuePort}`).join(","),
      MOS_TASK_S3_BASE: env.MOS_TASK_S3_BASE?.trim() || `http://${self.host}:${apiPort}`,
    },
  };
}

/** 客户端读配置时补上本机集群地址：多机时记录和索引不在 127.0.0.1 上监听。 */
export function withClusterDefaults<T extends Env>(env: T): T {
  if (!env.MOS_CLUSTER?.trim()) return env;
  const { vars } = clusterLayout(env);
  return {
    ...env,
    RECORD_HOST: env.RECORD_HOST || vars.MOS_SELF_HOST,
    S3DFS_INDEX_HOST: env.S3DFS_INDEX_HOST || vars.MOS_SELF_HOST,
    MOS_TASK_S3_BASE: env.MOS_TASK_S3_BASE || vars.MOS_TASK_S3_BASE,
  };
}
