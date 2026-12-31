import { describe, expect, test } from "bun:test";
import { explain, fits, type Node, type Program } from "./place.ts";
import { planPlacement } from "./task-placement.ts";
import {
  evaluateRtFirmwareRelease,
  planAlertPreemption,
  reconcileServices,
  type ServiceSpec,
} from "./service-reconcile.ts";
import { buildTaskRecord, jobOutputKeys, type TaskRecord } from "./task-record.ts";

function makeNode(id: string, zone: string, extra: Partial<Node> = {}): Node {
  return {
    id,
    zone,
    os: "linux",
    arch: "amd64",
    wasm: false,
    capacity: { cpu: 16, memoryMiB: 32768, gpu: 0 },
    remaining: { cpu: 16, memoryMiB: 32768, gpu: 0 },
    load: { active: 0, slots: 4 },
    ...extra,
  };
}

describe("污点隔离、GPU 防误占、Service 自愈与全舰警戒联动", () => {
  test("硬污点隔离硬实时节点，且纯 CPU 任务自动避开 GPU 节点", () => {
    const rtNode = makeNode("rt-01", "bay-01", {
      os: "rtos",
      arch: "rad750",
      taints: [{ key: "rt-deterministic", effect: "NoExecute" }],
    });
    const gpuNode = makeNode("gpu-01", "bay-01", {
      capacity: { cpu: 64, memoryMiB: 524288, gpu: 8 },
      remaining: { cpu: 64, memoryMiB: 524288, gpu: 8 },
    });
    const cpuNode = makeNode("cpu-01", "bay-01");

    const normalJob: Program = {
      name: "cron-audit",
      os: "linux",
      arch: "amd64",
      resources: { cpu: 2, memoryMiB: 2048 },
    };
    const rogueRtJob: Program = { name: "rogue-rt", os: "rtos", arch: "rad750" };

    // 未声明容忍的普通程序无法进入硬实时节点，且 explain 给出清晰污点原因
    expect(fits(rogueRtJob, rtNode)).toBe(false);
    expect(explain(rogueRtJob, [rtNode])).toContain("rt-deterministic:NoExecute");

    // 纯 CPU 任务在同时有 GPU 与 CPU 节点时 100% 落到 CPU 节点，不误占 GPU 节点
    const placed = planPlacement(normalJob, [gpuNode, cpuNode], "cpu-job-1");
    expect(placed.label).toContain(".16.32768.0");
    expect(placed.workers[0]?.id).toBe("cpu-01");

    // 只有 GPU 节点存在时作为软保护允许兜底，不误伤单节点集群
    const fallback = planPlacement(normalJob, [gpuNode], "cpu-job-fallback");
    expect(fallback.label).toContain(".64.524288.8");
  });

  test("长驻 Service 跨舱分散部署、两舱断电自动跨舱自愈与 Red Alert 降载", () => {
    const nodes: Node[] = [
      makeNode("b1-ops-1", "bay-01"),
      makeNode("b2-ops-1", "bay-02"),
      makeNode("b3-ops-1", "bay-03"),
      makeNode("b4-ops-1", "bay-04"),
      makeNode("b5-ops-1", "bay-05"),
      makeNode("b6-ops-1", "bay-06"),
    ];
    const specs: ServiceSpec[] = [
      {
        name: "wms-inventory",
        namespace: "ns/logistics",
        replicas: 4,
        stateful: true,
        criticality: "essential",
        program: { name: "wms-api", os: "linux", arch: "amd64", runtimeProfile: "service", resources: { cpu: 4, memoryMiB: 8192 } },
      },
      {
        name: "science-model-hub",
        namespace: "ns/science",
        replicas: 2,
        criticality: "sheddable",
        alertReplicas: { "red-alert": 0 },
        program: { name: "science-hub", os: "linux", arch: "amd64", runtimeProfile: "service", resources: { cpu: 4, memoryMiB: 8192 } },
      },
    ];

    // 初始部署：4 副本跨 4 个不同舱段
    const init = reconcileServices(specs, [], nodes, "normal");
    expect(init.totalAfterHealthy).toBe(6);
    expect(init.services[0]?.zonesCovered).toBe(4);

    // 模拟 bay-01 与 bay-02 两舱战损离线 + 切入 Red Alert
    const surviving = nodes.filter((n) => n.zone !== "bay-01" && n.zone !== "bay-02");
    const red = reconcileServices(specs, init.nextInstances, surviving, "red-alert");
    const wms = red.services.find((s) => s.name === "wms-inventory")!;
    const sci = red.services.find((s) => s.name === "science-model-hub")!;
    // 仓库 WMS 丢失副本全部在剩余健康舱段自愈至 4/4；非关键科研网关自动降载到 0
    expect(wms.afterHealthy).toBe(4);
    expect(wms.healed).toBeGreaterThan(0);
    expect(sci.afterHealthy).toBe(0);
  });

  test("Red Alert 开启跨命名空间抢占科研低优任务，同时绝对保护维生与医疗命名空间", () => {
    const mk = (id: string, namespace: string, priority: number, startedAt: number): TaskRecord => ({
      ...buildTaskRecord({ id, program: "job", namespace, outputs: jobOutputKeys(namespace, id) }),
      state: "running",
      priority,
      startedAt,
    });
    const running = [
      mk("eclss-1", "ns/eclss", 10, 2000),
      mk("med-1", "ns/crew-med", 10, 2000),
      mk("sci-1", "ns/science", 10, 3000),
      mk("ops-1", "ns/fleet-ops", 5, 4000),
    ];

    // 平时模式：不跨命名空间
    const normalVictims = planAlertPreemption("normal", {
      jobId: "combat-evade",
      namespace: "ns/combat",
      priority: -20,
      limit: 4,
    }, running);
    expect(normalVictims).toHaveLength(0);

    // Red Alert 模式：跨命名空间抢占 science 和 fleet-ops，绝不碰 eclss 和 crew-med
    const redVictims = planAlertPreemption("red-alert", {
      jobId: "combat-evade",
      namespace: "ns/combat",
      priority: -20,
      limit: 4,
    }, running);
    expect(redVictims.map((v) => v.id)).toEqual(["sci-1", "ops-1"]);
  });

  test("硬实时签名镜像双人审批 + 污点容忍校验", () => {
    const rtNodes = [
      makeNode("rt-01", "bay-01", { os: "rtos", arch: "rad750", taints: [{ key: "rt-deterministic", effect: "NoExecute" }] }),
      makeNode("rt-02", "bay-02", { os: "rtos", arch: "rad750", taints: [{ key: "rt-deterministic", effect: "NoExecute" }] }),
    ];
    const rtProg: Program = {
      name: "gnc-firmware-v4",
      os: "rtos",
      arch: "rad750",
      runtimeProfile: "rt-deterministic",
      tolerations: [{ key: "rt-deterministic", effect: "NoExecute" }],
    };

    // 单人审批被拒
    expect(evaluateRtFirmwareRelease({
      id: "rel-1", version: "4.2.1", signature: "ed25519:valid-sig", approvers: ["captain"], slot: "B", program: rtProg,
    }, rtNodes).approved).toBe(false);

    // 无容忍被调度内核拒绝
    expect(evaluateRtFirmwareRelease({
      id: "rel-2", version: "4.2.1", signature: "ed25519:valid-sig", approvers: ["captain", "chief-eng"], slot: "B",
      program: { ...rtProg, tolerations: undefined },
    }, rtNodes).approved).toBe(false);

    // 签名 + 双人审批 + 污点容忍全部合规：统一通过 Mos 纳管下发至 B 槽位
    const ok = evaluateRtFirmwareRelease({
      id: "rel-3", version: "4.2.1", signature: "ed25519:valid-sig", approvers: ["captain", "chief-eng"], slot: "B", program: rtProg,
    }, rtNodes);
    expect(ok.approved).toBe(true);
    expect(ok.matchedRtNodes).toBe(2);
  });
});
