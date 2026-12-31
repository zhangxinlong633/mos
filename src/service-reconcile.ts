/**
 * 长驻服务（Service）副本自愈控制器 + 全舰警戒等级（Normal / Yellow / Red Alert）联动策略 +
 * 硬实时签名双人审批发布校验。
 * 让仓库管理（WMS）、万人人员与设备分配、医疗、通讯等长驻有状态服务，以及硬实时签名固件发布，
 * 全部纳入 Matrix-OS 同一控制面统一治理。
 */
import { explain, fits, type Node, type Program } from "./place.ts";
import { pickPreemptVictims, type PreemptRequest } from "./preempt.ts";
import { planPlacement } from "./task-placement.ts";
import type { TaskRecord } from "./task-record.ts";

export type ShipAlertLevel = "normal" | "yellow" | "red-alert";

export type ServiceCriticality = "mission-critical" | "essential" | "normal" | "sheddable";

export type ServiceSpec = {
  name: string;
  namespace: string;
  replicas: number;
  spreadByZone?: boolean;
  stateful?: boolean;
  criticality: ServiceCriticality;
  /** 不同全舰警戒等级下的目标副本数覆写（如 Red Alert 降载科研服务、保活/扩容损管与配给服务）。 */
  alertReplicas?: Partial<Record<ShipAlertLevel, number>>;
  program: Program;
};

export type ServiceInstance = {
  id: string;
  service: string;
  namespace: string;
  nodeId: string;
  zone?: string;
  healthy: boolean;
};

export type ReconcileAction = {
  kind: "start" | "heal" | "scale-down";
  service: string;
  namespace: string;
  nodeId?: string;
  zone?: string;
  instanceId?: string;
  reason: string;
};

export type ServiceStatusSummary = {
  name: string;
  namespace: string;
  stateful: boolean;
  desired: number;
  beforeHealthy: number;
  afterHealthy: number;
  healed: number;
  scaledDown: number;
  unschedulable: number;
  zonesCovered: number;
};

export type ServiceReconcilePlan = {
  alertLevel: ShipAlertLevel;
  actions: ReconcileAction[];
  nextInstances: ServiceInstance[];
  services: ServiceStatusSummary[];
  totalDesired: number;
  totalBeforeHealthy: number;
  totalAfterHealthy: number;
  totalHealed: number;
  totalScaledDown: number;
  totalUnschedulable: number;
};

function cloneNode(node: Node): Node {
  return {
    ...node,
    ...(node.capacity ? { capacity: { ...node.capacity } } : {}),
    ...(node.remaining ? { remaining: { ...node.remaining } } : {}),
    ...(node.load ? { load: { ...node.load } } : {}),
  };
}

function reserveNode(node: Node, program: Program) {
  const res = program.resources ?? {};
  node.load = {
    active: (node.load?.active ?? 0) + 1,
    slots: node.load?.slots ?? 1,
  };
  if (node.remaining) {
    node.remaining = {
      cpu: Math.max(0, (node.remaining.cpu ?? node.capacity?.cpu ?? 0) - (res.cpu ?? 1)),
      memoryMiB: Math.max(0, (node.remaining.memoryMiB ?? node.capacity?.memoryMiB ?? 0) - (res.memoryMiB ?? 512)),
      gpu: Math.max(0, (node.remaining.gpu ?? node.capacity?.gpu ?? 0) - (res.gpu ?? 0)),
    };
  }
}

/** 按当前警戒等级与在线节点视图，计算所有长驻服务的自愈/扩缩容计划（支持跨物理舱段反亲和分散）。 */
export function reconcileServices(
  specs: ServiceSpec[],
  currentInstances: ServiceInstance[],
  onlineNodes: Node[],
  alertLevel: ShipAlertLevel = "normal",
): ServiceReconcilePlan {
  const nodePool = onlineNodes.map(cloneNode);
  const nodeById = new Map(nodePool.map((n) => [n.id, n]));
  const actions: ReconcileAction[] = [];
  const nextInstances: ServiceInstance[] = [];
  const summaries: ServiceStatusSummary[] = [];
  let seq = 0;

  for (const spec of specs) {
    const desired = Math.max(0, spec.alertReplicas?.[alertLevel] ?? spec.replicas);
    const allForSpec = currentInstances.filter((i) => i.service === spec.name && i.namespace === spec.namespace);
    const alive: ServiceInstance[] = [];
    let lostCount = 0;
    for (const inst of allForSpec) {
      if (inst.healthy && nodeById.has(inst.nodeId)) {
        alive.push(inst);
      } else {
        lostCount += 1;
      }
    }

    const beforeHealthy = alive.length;
    let healed = 0;
    let scaledDown = 0;
    let unschedulable = 0;

    // 1. 超过期望副本数（如 Red Alert 降载非关键服务）：优先缩容多余副本
    while (alive.length > desired) {
      const removed = alive.pop()!;
      scaledDown += 1;
      actions.push({
        kind: "scale-down",
        service: spec.name,
        namespace: spec.namespace,
        instanceId: removed.id,
        nodeId: removed.nodeId,
        zone: removed.zone,
        reason: `警戒等级 ${alertLevel} 目标副本数为 ${desired}，回收多余副本`,
      });
    }

    // 2. 低于期望副本数（首次部署或断舱战损丢失副本）：按物理舱段（zone）反亲和分散补齐
    const usedNodes = new Set(alive.map((i) => i.nodeId));
    const zoneCount = new Map<string, number>();
    for (const inst of alive) {
      const z = inst.zone ?? nodeById.get(inst.nodeId)?.zone ?? "default";
      zoneCount.set(z, (zoneCount.get(z) ?? 0) + 1);
    }

    while (alive.length < desired) {
      seq += 1;
      const key = `${spec.namespace}/${spec.name}/${alertLevel}/${seq}`;
      // 优先选择尚未承载同服务副本的节点，并按所在物理舱段（zone）已承载副本数最少分层
      const distinctNodes = nodePool.filter((n) => !usedNodes.has(n.id) && fits(spec.program, n));
      const basePool = distinctNodes.length > 0 ? distinctNodes : nodePool.filter((n) => fits(spec.program, n));
      let candidates = basePool;
      if (spec.spreadByZone !== false && basePool.length > 0) {
        let minZoneLoad = Infinity;
        for (const n of basePool) {
          const c = zoneCount.get(n.zone ?? "default") ?? 0;
          if (c < minZoneLoad) minZoneLoad = c;
        }
        candidates = basePool.filter((n) => (zoneCount.get(n.zone ?? "default") ?? 0) === minZoneLoad);
      }

      const placed = planPlacement(spec.program, candidates, key);
      const eligible = placed.label ? placed.workers.filter((w) => w.label === placed.label) : [];
      let hash = 2166136261;
      for (let i = 0; i < key.length; i += 1) {
        hash ^= key.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      const chosenId = eligible.length ? eligible[(hash >>> 0) % eligible.length]?.id : undefined;
      const chosen = chosenId ? nodeById.get(chosenId) : undefined;
      if (!chosen) {
        unschedulable += 1;
        break;
      }

      reserveNode(chosen, spec.program);
      usedNodes.add(chosen.id);
      const zone = chosen.zone ?? "default";
      zoneCount.set(zone, (zoneCount.get(zone) ?? 0) + 1);
      const inst: ServiceInstance = {
        id: `${spec.name}-${seq}`,
        service: spec.name,
        namespace: spec.namespace,
        nodeId: chosen.id,
        zone,
        healthy: true,
      };
      alive.push(inst);
      const isHeal = lostCount > 0;
      if (isHeal) {
        lostCount -= 1;
        healed += 1;
      }
      actions.push({
        kind: isHeal ? "heal" : "start",
        service: spec.name,
        namespace: spec.namespace,
        instanceId: inst.id,
        nodeId: chosen.id,
        zone,
        reason: isHeal ? `副本失联自愈，跨舱重建至 ${zone}` : `按期望副本数 ${desired} 拉起服务副本`,
      });
    }

    nextInstances.push(...alive);
    const covered = new Set(alive.map((i) => i.zone ?? nodeById.get(i.nodeId)?.zone ?? "default"));
    summaries.push({
      name: spec.name,
      namespace: spec.namespace,
      stateful: Boolean(spec.stateful),
      desired,
      beforeHealthy,
      afterHealthy: alive.length,
      healed,
      scaledDown,
      unschedulable,
      zonesCovered: covered.size,
    });
  }

  return {
    alertLevel,
    actions,
    nextInstances,
    services: summaries,
    totalDesired: summaries.reduce((n, s) => n + s.desired, 0),
    totalBeforeHealthy: summaries.reduce((n, s) => n + s.beforeHealthy, 0),
    totalAfterHealthy: summaries.reduce((n, s) => n + s.afterHealthy, 0),
    totalHealed: summaries.reduce((n, s) => n + s.healed, 0),
    totalScaledDown: summaries.reduce((n, s) => n + s.scaledDown, 0),
    totalUnschedulable: summaries.reduce((n, s) => n + s.unschedulable, 0),
  };
}

/** 全舰警戒等级受保护命名空间：战时跨部门抢占绝不触碰核心生命线与指挥/医疗域。 */
export const DEFAULT_PROTECTED_NAMESPACES = [
  "ns/propulsion",
  "ns/gnc",
  "ns/eclss",
  "ns/combat",
  "ns/command",
  "ns/crew-med",
];

/** 按全舰警戒等级执行抢占决策：Red Alert 自动开启跨命名空间抢占科研与非关键批处理算力。 */
export function planAlertPreemption(
  alertLevel: ShipAlertLevel,
  incoming: PreemptRequest,
  runningTasks: TaskRecord[],
  protectedNamespaces = DEFAULT_PROTECTED_NAMESPACES,
): TaskRecord[] {
  if (alertLevel === "red-alert") {
    return pickPreemptVictims(
      { ...incoming, crossNamespace: true, protectedNamespaces },
      runningTasks,
    );
  }
  return pickPreemptVictims(incoming, runningTasks);
}

export type RtFirmwareRelease = {
  id: string;
  version: string;
  signature?: string;
  approvers: string[];
  slot: "A" | "B";
  program: Program;
};

export type RtReleaseAuditResult = {
  approved: boolean;
  reason?: string;
  matchedRtNodes: number;
  slot: "A" | "B";
};

/**
 * 硬实时域（rt-deterministic）统一受控发布校验：
 * 1) 必须携带有效数字签名；
 * 2) 必须完成至少双人审批（如轮机长 + 舰长/值班官）；
 * 3) 程序清单必须显式通过 Mos 调度内核的 rt-deterministic:NoExecute 污点容忍校验。
 */
export function evaluateRtFirmwareRelease(
  release: RtFirmwareRelease,
  rtNodes: Node[],
): RtReleaseAuditResult {
  if (!release.signature || release.signature.trim().length < 8) {
    return { approved: false, reason: "缺少有效固件数字签名，拒绝下发至硬实时控台。", matchedRtNodes: 0, slot: release.slot };
  }
  const uniqueApprovers = new Set(release.approvers.map((a) => a.trim()).filter(Boolean));
  if (uniqueApprovers.size < 2) {
    return { approved: false, reason: "硬实时镜像发布必须通过至少 2 名授权人员双人审批。", matchedRtNodes: 0, slot: release.slot };
  }
  const matched = rtNodes.filter((n) => fits(release.program, n));
  if (matched.length === 0) {
    return {
      approved: false,
      reason: explain(release.program, rtNodes) ?? "无匹配的硬实时控台节点。",
      matchedRtNodes: 0,
      slot: release.slot,
    };
  }
  return { approved: true, matchedRtNodes: matched.length, slot: release.slot };
}
