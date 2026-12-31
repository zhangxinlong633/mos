import { describe, expect, test } from "bun:test";
import { parseNodeTaints, type Node } from "./place.ts";
import { nodeFromWorker, workerLabels } from "./task-placement.ts";
import {
  listRtReleases,
  listServiceSpecs,
  readAlertState,
  reconcileAndPersistServices,
  removeServiceSpec,
  starshipServicePresets,
  startServiceReconciler,
  transitionAlertLevel,
  upsertServiceSpec,
  verifyAndRecordRtRelease,
  type ServiceStoreDeps,
} from "./service-store.ts";
import { buildTaskRecord, jobOutputKeys, type TaskRecord } from "./task-record.ts";

function createMemoryDeps(initialNodes: Node[], runningTasks: TaskRecord[] = []) {
  const kv = new Map<string, string>();
  const cancelled: string[] = [];
  const audits: { action: string; target: string; ok: boolean }[] = [];
  let nodes = [...initialNodes];

  const deps: ServiceStoreDeps = {
    async getRecord(key) {
      return kv.get(key) ?? null;
    },
    async putRecord(key, value) {
      kv.set(key, value);
    },
    async deleteRecord(key) {
      kv.delete(key);
    },
    async scanKeys(prefix) {
      return [...kv.keys()].filter((k) => k.startsWith(prefix)).sort();
    },
    async listOnlineNodes() {
      return nodes;
    },
    async listRunningTasks() {
      return runningTasks;
    },
    async cancelTask(jobId) {
      cancelled.push(jobId);
    },
    async audit(entry) {
      audits.push({ action: entry.action, target: entry.target, ok: entry.ok });
    },
    now: () => "2026-12-31T14:55:00.000Z",
  };
  return {
    deps,
    cancelled,
    audits,
    setNodes(next: Node[]) {
      nodes = next;
    },
  };
}

function mkNode(id: string, zone: string): Node {
  return {
    id,
    zone,
    os: "linux",
    arch: "amd64",
    wasm: false,
    capacity: { cpu: 16, memoryMiB: 32768, gpu: 0 },
    remaining: { cpu: 16, memoryMiB: 32768, gpu: 0 },
    load: { active: 0, slots: 8 },
  };
}

describe("持久化 Service、警戒状态机与硬实时发布控制面", () => {
  test("服务落库、首次拉起、节点离线自愈、Red Alert 联动抢占与降载全闭环", async () => {
    const running: TaskRecord[] = [
      { ...buildTaskRecord({ id: "sci-job-1", program: "sim", namespace: "ns/science", outputs: jobOutputKeys("ns/science", "sci-job-1") }), state: "running", priority: 10, startedAt: 1000 },
      { ...buildTaskRecord({ id: "eclss-job-1", program: "life", namespace: "ns/eclss", outputs: jobOutputKeys("ns/eclss", "eclss-job-1") }), state: "running", priority: 10, startedAt: 1000 },
    ];
    const mem = createMemoryDeps([
      mkNode("n1", "bay-01"),
      mkNode("n2", "bay-02"),
      mkNode("n3", "bay-03"),
    ], running);

    // 1. 写入飞船 6 大预设服务
    for (const preset of starshipServicePresets(2)) {
      await upsertServiceSpec(mem.deps, preset, "admin");
    }
    expect(await listServiceSpecs(mem.deps)).toHaveLength(6);

    // 2. 首次自愈巡检：全部拉起到期望副本
    const first = await reconcileAndPersistServices(mem.deps, { actor: "admin" });
    expect(first.plan.totalAfterHealthy).toBe(first.plan.totalDesired);
    expect(first.plan.totalUnschedulable).toBe(0);

    // 3. 模拟 n1 节点离线 + 切换至 Red Alert
    mem.setNodes([mkNode("n2", "bay-02"), mkNode("n3", "bay-03")]);
    const switched = await transitionAlertLevel(mem.deps, {
      level: "red-alert",
      reason: "小行星群逼近与 1 号舱失压",
      actor: "captain",
    });

    expect(switched.alert.level).toBe("red-alert");
    expect((await readAlertState(mem.deps)).level).toBe("red-alert");
    expect(switched.plan.totalHealed).toBeGreaterThan(0);
    expect(switched.plan.totalScaledDown).toBeGreaterThan(0);
    // 跨部门抢占科研任务，同时绝不触碰维生命名空间
    expect(switched.preemptedIds).toEqual(["sci-job-1"]);
    expect(mem.cancelled).toEqual(["sci-job-1"]);
    expect(switched.protectedUntouched).toBe(true);

    // 4. 删除服务
    await removeServiceSpec(mem.deps, "ns/science", "science-model-hub", "admin");
    expect(await listServiceSpecs(mem.deps)).toHaveLength(5);
  });

  test("硬实时签名双人审批发布校验并留存审计记录", async () => {
    const mem = createMemoryDeps([]);
    const bad = await verifyAndRecordRtRelease(
      mem.deps,
      {
        id: "fw-bad-1",
        version: "5.3.0",
        signature: "ed25519:valid-signature",
        approvers: ["captain"],
        slot: "B",
        program: {
          name: "gnc-fw",
          os: "rtos",
          arch: "rad750",
          tolerations: [{ key: "rt-deterministic", effect: "NoExecute" }],
        },
      },
      "captain",
    );
    expect(bad.result.approved).toBe(false);

    const ok = await verifyAndRecordRtRelease(
      mem.deps,
      {
        id: "fw-ok-2",
        version: "5.3.0",
        signature: "ed25519:valid-signature",
        approvers: ["captain", "chief-engineer"],
        slot: "B",
        program: {
          name: "gnc-fw",
          os: "rtos",
          arch: "rad750",
          tolerations: [{ key: "rt-deterministic", effect: "NoExecute" }],
        },
      },
      "captain",
    );
    expect(ok.result.approved).toBe(true);
    expect(ok.result.matchedRtNodes).toBe(1);
    const history = await listRtReleases(mem.deps);
    expect(history).toHaveLength(2);
  });

  test("zone 与 taints 经由真实 workerLabels / nodeFromWorker 心跳无损透传，且后台巡检器自动自愈", async () => {
    const taints = parseNodeTaints("rt-deterministic:NoExecute,dedicated=wms:NoSchedule,gpu:PreferNoSchedule");
    expect(taints).toHaveLength(3);
    const orig: Node = {
      id: "bay04-rt-01",
      os: "linux",
      arch: "amd64",
      wasm: false,
      zone: "bay-04",
      capacity: { cpu: 16, memoryMiB: 32768, gpu: 0 },
      taints,
    };
    const labels = workerLabels(orig);
    const restored = nodeFromWorker({ id: orig.id, labels });
    expect(restored?.zone).toBe("bay-04");
    expect(restored?.taints).toEqual(taints);

    // 验证自治后台巡检器：节点离线时 trigger() 自动自愈，稳定期二次巡检不产生多余写入
    let putCount = 0;
    const mem = createMemoryDeps([mkNode("n1", "bay-01"), mkNode("n2", "bay-02")]);
    const trackedDeps: ServiceStoreDeps = {
      ...mem.deps,
      async putRecord(k, v) {
        putCount += 1;
        return mem.deps.putRecord(k, v);
      },
    };
    await upsertServiceSpec(trackedDeps, starshipServicePresets(2)[0]!, "admin");
    const rec = startServiceReconciler(() => trackedDeps, { intervalSec: 0 });
    await rec.trigger();
    expect(rec.status().lastHealthy).toBe(2);
    const putsAfterFirst = putCount;
    // 无变化再次巡检：零多余 KV 写入
    await rec.trigger();
    expect(putCount).toBe(putsAfterFirst);
    // n1 离线后再次巡检：自动自愈 1 副本
    mem.setNodes([mkNode("n2", "bay-02"), mkNode("n3", "bay-03")]);
    await rec.trigger();
    expect(rec.status().totalHealed).toBe(1);
    expect(rec.status().lastHealthy).toBe(2);
    rec.stop();
  });
});
