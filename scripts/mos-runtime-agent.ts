/**
 * 独立节点多副本常驻运行代理（供只跑 worker、不跑 Gateway 的物理节点使用）。
 * 从分布式 dleveldb 读取全局常驻服务声明与分派表，仅在本机拉起分配给本机（selfNodeId）的副本，
 * 并将本机可达端点注册回 dleveldb 服务发现表，配合任意 Gateway 实现跨物理机不掉线多副本水平扩展。
 *
 * 用法：bun scripts/mos-runtime-agent.ts
 */
import { networkInterfaces } from "node:os";
import path from "node:path";
import { getFileBytes, listWorkers, openClient, putFile } from "../src/client.ts";
import { DistributedRuntimeCoordinator } from "../src/distributed-runtime.ts";
import { createHybridModelKv } from "../src/model-store.ts";
import { localNodeId } from "../src/node-identity.ts";
import type { Node } from "../src/place.ts";
import { ReplicaRuntime } from "../src/replica-runtime.ts";
import { nodeFromWorker } from "../src/task-placement.ts";

function firstLanIp(): string {
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list ?? []) {
      if (!item.internal && item.family === "IPv4") return item.address;
    }
  }
  return "127.0.0.1";
}

const root = path.resolve(process.env.MOS_ROOT ?? path.join(import.meta.dir, ".."));
const { env, namespace } = await openClient(root);
if (env.MOS_TLS === "1") {
  process.env.MOS_TLS = "1";
  process.env.MOS_TLS_CERT = env.MOS_TLS_CERT;
  process.env.MOS_TLS_KEY = env.MOS_TLS_KEY;
  process.env.MOS_TLS_CA = env.MOS_TLS_CA;
}

const selfNodeId = localNodeId(env);
const advertiseHost = (env.MOS_ADVERTISE_HOST || env.MOS_PUBLIC_HOST || firstLanIp()).trim();
const zone = (env.MOS_ZONE || env.MOS_BAY || "").trim() || undefined;
const kv = createHybridModelKv(env, namespace, path.join(root, "var/models-state.json"));
const s3Storage = {
  async getBytes(bucket: string, key: string): Promise<Uint8Array | null> {
    const res = await getFileBytes(env, namespace, bucket, key);
    return res ? new Uint8Array(res.bytes) : null;
  },
  async putBytes(bucket: string, key: string, bytes: Uint8Array): Promise<void> {
    await putFile(env, namespace, bucket, key, bytes);
  },
};
const runtime = new ReplicaRuntime({
  root,
  host: advertiseHost === "127.0.0.1" ? "127.0.0.1" : "0.0.0.0",
  basePort: Number(env.MOS_RUNTIME_PORT_BASE ?? process.env.MOS_RUNTIME_PORT_BASE ?? "19100") || 19100,
  maxPort: 19999,
  storage: s3Storage,
});
const coordinator = new DistributedRuntimeCoordinator({
  kv,
  runtime,
  selfNodeId,
  advertiseHost,
  zone,
  listOnlineNodes: async () => {
    const workers = await listWorkers(env).catch(() => []);
    return workers.map((w) => nodeFromWorker(w)).filter((n): n is Node => n !== null);
  },
  syncIntervalMs: Number(env.MOS_RUNTIME_SYNC_MS ?? "5000") || 5000,
});

console.log(`Mos 节点常驻运行代理已启动 node=${selfNodeId} advertise=${advertiseHost}${zone ? ` zone=${zone}` : ""}`);
const first = await coordinator.syncOnce();
console.log(`首轮同步完成：全局服务 ${first.specsCount} 个，本机认领运行 ${first.localRunning} 副本，上报端点 ${first.publishedEndpoints} 个`);

let stopping = false;
async function shutdown(sig: string) {
  if (stopping) return;
  stopping = true;
  console.log(`收到 ${sig}，注销本机服务端点租约并停止本机托管副本…`);
  await coordinator.stop();
  await runtime.stopAll();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
