import { describe, expect, test } from "bun:test";
import path from "node:path";
import { ReplicaRuntime, type ReplicaServiceSpec } from "./replica-runtime.ts";
import { deleteRuntimeSpec, listRuntimeSpecs, saveRuntimeSpec } from "./replica-store.ts";
import type { ModelKvAdapter } from "./model-store.ts";

function memoryKv(): ModelKvAdapter {
  const m = new Map<string, string>();
  return {
    async get(k) { return m.get(k) ?? null; },
    async put(k, v) { m.set(k, v); },
    async del(k) { m.delete(k); },
    async scan(prefix) { return [...m.keys()].filter((k) => k.startsWith(prefix)).sort(); },
  };
}

describe("通用不掉线多副本运行引擎 (ReplicaRuntime)", () => {
  test("业务自定命令拉起 2 副本 → 轮询负载均衡 → 击毙 1 副本不断流自动切备 + 崩溃自愈 → 无损扩缩容 → 先启后停滚动重启", async () => {
    const kv = memoryKv();
    const root = path.resolve(import.meta.dir, "..");
    const rt = new ReplicaRuntime({
      root,
      basePort: 19200 + Math.floor(Math.random() * 400),
      maxPort: 19999,
      probeIntervalMs: 0,
    });

    const spec: ReplicaServiceSpec = {
      name: "biz-demo",
      namespace: "mos",
      command: [process.execPath || "bun", "scripts/mos-model-echo.ts", "--host", "{HOST}", "--port", "{PORT}", "--model", "{SERVICE_NAME}"],
      replicas: 2,
      health: { path: "/health", failThreshold: 1 },
      routePrefix: "/svc/biz-demo",
      stripPrefix: true,
      publicApi: true,
      enabled: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    try {
      await saveRuntimeSpec(kv, spec);
      expect(await listRuntimeSpecs(kv)).toHaveLength(1);

      // 1. 拉起 2 副本并确认全部就绪
      const initial = await rt.apply(spec);
      expect(initial.readyReplicas).toBe(2);
      expect(initial.totalReplicas).toBe(2);
      const pid0 = initial.replicas[0]!.pid!;
      const pid1 = initial.replicas[1]!.pid!;
      expect(pid0).toBeGreaterThan(0);
      expect(pid1).toBeGreaterThan(0);

      // 2. 连续 2 次请求通过通用 /svc/biz-demo 路由轮询到 2 个不同副本
      const reqA = new Request("http://localhost/svc/biz-demo/health");
      const reqB = new Request("http://localhost/svc/biz-demo/health");
      const resA = await rt.proxyHttp(reqA, "/svc/biz-demo/health");
      const resB = await rt.proxyHttp(reqB, "/svc/biz-demo/health");
      expect(resA?.status).toBe(200);
      expect(resB?.status).toBe(200);
      expect(resA?.headers.get("x-mos-replica")).not.toBe(resB?.headers.get("x-mos-replica"));

      // 3. 故障注入：SIGKILL 击毙第一个副本，紧接着发请求应零感知自动切备到存活副本
      process.kill(pid0, "SIGKILL");
      await Bun.sleep(150);
      const afterKill = await rt.proxyHttp(new Request("http://localhost/svc/biz-demo/health"), "/svc/biz-demo/health");
      expect(afterKill?.status).toBe(200);
      const afterKill2 = await rt.proxyHttp(new Request("http://localhost/svc/biz-demo/health"), "/svc/biz-demo/health");
      expect(afterKill2?.status).toBe(200);

      // 等待退避自愈重启，确认恢复到 2/2 ready 且 restarts >= 1
      for (let i = 0; i < 20; i += 1) {
        await rt.probeAll();
        const v = rt.viewOf("biz-demo")!;
        if (v.readyReplicas === 2 && v.replicas.some((r) => r.restarts >= 1)) break;
        await Bun.sleep(120);
      }
      const healed = rt.viewOf("biz-demo")!;
      expect(healed.readyReplicas).toBe(2);
      expect(healed.replicas.some((r) => r.restarts >= 1)).toBe(true);

      // 4. 无损动态扩容 2 -> 3（保留原存活副本 PID 不重启），再缩容回 2
      const keptPid = healed.replicas.find((r) => r.pid === pid1)?.pid;
      const scaledUp = await rt.scale("biz-demo", 3);
      expect(scaledUp.readyReplicas).toBe(3);
      expect(scaledUp.replicas.some((r) => r.pid === keptPid)).toBe(true);

      const scaledDown = await rt.scale("biz-demo", 2);
      expect(scaledDown.readyReplicas).toBe(2);

      // 5. 先启后停无损滚动重启：全部旧 PID 替换为全新就绪 PID
      const beforePids = new Set(scaledDown.replicas.map((r) => r.pid));
      const rolled = await rt.rollingRestart("biz-demo", 4000);
      expect(rolled.replaced).toBe(2);
      expect(rolled.view.readyReplicas).toBe(2);
      for (const r of rolled.view.replicas) {
        expect(beforePids.has(r.pid)).toBe(false);
      }

      await deleteRuntimeSpec(kv, "biz-demo");
      expect(await listRuntimeSpecs(kv)).toHaveLength(0);
    } finally {
      await rt.stopAll();
    }
  });
});
