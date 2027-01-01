import { describe, expect, test } from "bun:test";
import path from "node:path";
import { DistributedRuntimeCoordinator, planClusterAssignments } from "./distributed-runtime.ts";
import type { ModelKvAdapter } from "./model-store.ts";
import type { Node } from "./place.ts";
import { ReplicaRuntime, type ReplicaServiceSpec } from "./replica-runtime.ts";
import { saveRuntimeSpec } from "./replica-store.ts";

function memoryKv(): ModelKvAdapter {
  const m = new Map<string, string>();
  return {
    async get(k) { return m.get(k) ?? null; },
    async put(k, v) { m.set(k, v); },
    async del(k) { m.delete(k); },
    async scan(prefix) { return [...m.keys()].filter((k) => k.startsWith(prefix)).sort(); },
  };
}

function mkNode(id: string, zone: string, extra: Partial<Node> = {}): Node {
  return {
    id,
    zone,
    os: "linux",
    arch: "amd64",
    wasm: false,
    capacity: { cpu: 16, memoryMiB: 32768, gpu: 0 },
    remaining: { cpu: 16, memoryMiB: 32768, gpu: 0 },
    load: { active: 0, slots: 8 },
    ...extra,
  };
}

describe("跨物理机分布式多副本常驻服务协同 (DistributedRuntimeCoordinator)", () => {
  test("planClusterAssignments 按物理区均匀打散并严格遵守硬污点隔离", () => {
    const spec: ReplicaServiceSpec = {
      name: "biz-api",
      namespace: "mos",
      command: ["echo"],
      replicas: 6,
      enabled: true,
      createdAt: "2027-01-01T00:00:00Z",
      updatedAt: "2027-01-01T00:00:00Z",
    };
    const nodes = [
      mkNode("n-190", "bay-01"),
      mkNode("n-191", "bay-02"),
      mkNode("n-192", "bay-03"),
      mkNode("rt-01", "bay-04", { taints: [{ key: "rt-deterministic", effect: "NoExecute" }] }),
    ];
    const plan = planClusterAssignments(spec, nodes);
    expect(plan.byNode).toEqual({ "n-190": 2, "n-191": 2, "n-192": 2 });
    expect(plan.byNode["rt-01"]).toBeUndefined();
  });

  test("真实 3 节点跨机多副本拉起 → 全集群轮询路由 → 整机断电不断流自动跨机补齐 6/6 → 节点回归自动再均衡", async () => {
    const kv = memoryKv();
    const root = path.resolve(import.meta.dir, "..");
    let liveNodes: Node[] = [
      mkNode("node-190", "bay-01"),
      mkNode("node-191", "bay-02"),
      mkNode("node-192", "bay-03"),
    ];

    const base = 19300 + Math.floor(Math.random() * 200);
    const rt190 = new ReplicaRuntime({ root, basePort: base, maxPort: base + 19, probeIntervalMs: 0 });
    const rt191 = new ReplicaRuntime({ root, basePort: base + 20, maxPort: base + 39, probeIntervalMs: 0 });
    const rt192 = new ReplicaRuntime({ root, basePort: base + 40, maxPort: base + 59, probeIntervalMs: 0 });

    const c190 = new DistributedRuntimeCoordinator({
      kv, runtime: rt190, selfNodeId: "node-190", advertiseHost: "127.0.0.1", zone: "bay-01",
      listOnlineNodes: async () => liveNodes, syncIntervalMs: 0, endpointCacheMs: 0,
    });
    const c191 = new DistributedRuntimeCoordinator({
      kv, runtime: rt191, selfNodeId: "node-191", advertiseHost: "127.0.0.1", zone: "bay-02",
      listOnlineNodes: async () => liveNodes, syncIntervalMs: 0, endpointCacheMs: 0,
    });
    const c192 = new DistributedRuntimeCoordinator({
      kv, runtime: rt192, selfNodeId: "node-192", advertiseHost: "127.0.0.1", zone: "bay-03",
      listOnlineNodes: async () => liveNodes, syncIntervalMs: 0, endpointCacheMs: 0,
    });

    try {
      // 1. 只需向全局 KV 提交一份 replicas: 6 声明
      await saveRuntimeSpec(kv, {
        name: "dist-biz",
        namespace: "mos",
        command: [process.execPath || "bun", "scripts/mos-model-echo.ts", "--host", "{HOST}", "--port", "{PORT}", "--model", "{SERVICE_NAME}"],
        replicas: 6,
        health: { path: "/health", failThreshold: 1 },
        routePrefix: "/svc/dist-biz",
        stripPrefix: true,
        publicApi: true,
        enabled: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      // 三台物理机各自认领执行
      await Promise.all([c190.syncOnce(), c191.syncOnce(), c192.syncOnce()]);
      expect(rt190.viewOf("dist-biz")?.readyReplicas).toBe(2);
      expect(rt191.viewOf("dist-biz")?.readyReplicas).toBe(2);
      expect(rt192.viewOf("dist-biz")?.readyReplicas).toBe(2);

      // 2. 从 node-190 网关发起 6 次请求，应均匀轮询命中全部 3 台物理机
      const hitNodes = new Set<string>();
      for (let i = 0; i < 6; i += 1) {
        const res = await c190.proxyClusterHttp(new Request("http://localhost/svc/dist-biz/health"), "/svc/dist-biz/health");
        expect(res?.status).toBe(200);
        if (res?.headers.get("x-mos-node")) hitNodes.add(res.headers.get("x-mos-node")!);
      }
      expect(hitNodes).toEqual(new Set(["node-190", "node-191", "node-192"]));

      // 3. 整机断电演练：node-191 彻底断电离线（进程全灭 + 心跳失联，但旧租约尚未过期！）
      const beforePids190 = new Set(rt190.viewOf("dist-biz")!.replicas.map((r) => r.pid));
      await rt191.stopAll();
      liveNodes = [mkNode("node-190", "bay-01"), mkNode("node-192", "bay-03")];

      // 断电瞬间立刻打 6 次流量：哪怕 node-191 旧租约还在，跨机代理也自动切备零报错！
      for (let i = 0; i < 6; i += 1) {
        const res = await c190.proxyClusterHttp(new Request("http://localhost/svc/dist-biz/health"), "/svc/dist-biz/health");
        expect(res?.status).toBe(200);
        expect(res?.headers.get("x-mos-node")).not.toBe("node-191");
      }

      // 4. 存活的 node-190 与 node-192 执行协同巡检：自动重派为 3 + 3 = 6，并保留原有健康 PID 不重启
      await Promise.all([c190.syncOnce(), c192.syncOnce()]);
      expect(rt190.viewOf("dist-biz")?.readyReplicas).toBe(3);
      expect(rt192.viewOf("dist-biz")?.readyReplicas).toBe(3);
      for (const oldPid of beforePids190) {
        expect(rt190.viewOf("dist-biz")!.replicas.some((r) => r.pid === oldPid)).toBe(true);
      }

      // 5. 模拟 node-191 修复回归：再次同步自动平滑再均衡回 2 + 2 + 2 = 6
      const rt191Recovered = new ReplicaRuntime({ root, basePort: base + 20, maxPort: base + 39, probeIntervalMs: 0 });
      const c191Recovered = new DistributedRuntimeCoordinator({
        kv, runtime: rt191Recovered, selfNodeId: "node-191", advertiseHost: "127.0.0.1", zone: "bay-02",
        listOnlineNodes: async () => liveNodes, syncIntervalMs: 0, endpointCacheMs: 0,
      });
      try {
        liveNodes = [mkNode("node-190", "bay-01"), mkNode("node-191", "bay-02"), mkNode("node-192", "bay-03")];
        await Promise.all([c190.syncOnce(), c191Recovered.syncOnce(), c192.syncOnce()]);
        expect(rt190.viewOf("dist-biz")?.readyReplicas).toBe(2);
        expect(rt191Recovered.viewOf("dist-biz")?.readyReplicas).toBe(2);
        expect(rt192.viewOf("dist-biz")?.readyReplicas).toBe(2);
        const clusterViews = await c190.listClusterViews();
        expect(clusterViews[0]?.clusterReadyReplicas).toBe(6);
        expect(clusterViews[0]?.assignment.byNode).toEqual({ "node-190": 2, "node-191": 2, "node-192": 2 });
      } finally {
        await c191Recovered.stop();
        await rt191Recovered.stopAll();
      }
    } finally {
      await Promise.all([c190.stop(), c191.stop(), c192.stop()]);
      await Promise.all([rt190.stopAll(), rt191.stopAll(), rt192.stopAll()]);
    }
  });
});
