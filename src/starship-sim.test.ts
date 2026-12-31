import { describe, expect, test } from "bun:test";
import { buildStarshipFleet, runTopologySimulation } from "./starship-sim.ts";

describe("3000 节点星际飞船全舰异构调度仿真", () => {
  test("编成严格覆盖 3000 台服务器、12 舱段与 8 类异构角色", () => {
    const fleet = buildStarshipFleet(12, 1);
    expect(fleet).toHaveLength(3000);
    const roles = new Set(fleet.map((s) => s.role));
    expect(roles.size).toBe(8);
    expect(fleet.filter((s) => s.role === "bridge-gnc-rtos")).toHaveLength(120);
  });

  test("单环 vs 12 舱联邦对比：硬实时 100% 拦截、数据就近命中、战损无损重路由、调度提速", () => {
    const flat = runTopologySimulation("flat-single-ring", { bays: 12, scale: 0.25 });
    const fed = runTopologySimulation("cell-federated", { bays: 12, scale: 0.25 });

    // 硬实时飞控任务 100% 被门禁拦截，绝不混入通用算力池
    expect(flat.rtosBlocked).toBeGreaterThan(0);
    expect(fed.rtosBlocked).toBe(flat.rtosBlocked);

    // 成组 GPU 训练、数据就近、GPU 防误占与全船统一管控（RTOS 纳管、长驻服务自愈、Red Alert 跨部门抢占）全部通过
    expect(fed.gangGroupsSucceeded).toBe(fed.gangGroupsTotal);
    expect(fed.dataLocalHitPct).toBe(100);
    expect(fed.gpuSpilloverTasks).toBe(0);
    expect(flat.gpuSpilloverTasks).toBe(0);
    expect(fed.preemptionVictimsEvicted).toBe(12);
    expect(fed.unifiedControl.rtFirmwareApproved).toBe(true);
    expect(fed.unifiedControl.rtManagedNodes).toBe(fed.rtosAirGapped);
    expect(fed.unifiedControl.rtUnauthorizedBlocked).toBe(fed.rtosAirGapped);
    expect(fed.unifiedControl.servicesInitialHealthy).toBe(fed.unifiedControl.servicesInitialDesired);
    expect(fed.unifiedControl.redAlertAfterHealthy).toBe(fed.unifiedControl.redAlertDesired);
    expect(fed.unifiedControl.redAlertHealed).toBeGreaterThan(0);
    expect(fed.unifiedControl.redAlertScaledDown).toBeGreaterThan(0);
    expect(fed.unifiedControl.redAlertProtectedUntouched).toBe(true);

    // 两舱失联战损下，跨舱重路由 100% 存活
    expect(fed.battleDamage.rerouteTasksSucceeded).toBe(fed.battleDamage.rerouteTasksSubmitted);

    // 分舱联邦彻底消除单环队列热点
    expect(fed.queueHotspotQps).toBeLessThan(flat.queueHotspotQps);
    expect(fed.catalogCasRisk).toBe("low");
  });
});
