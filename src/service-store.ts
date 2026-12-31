/**
 * 长驻服务（Service）、全舰警戒状态机（ShipAlertLevel）与硬实时双人审批发布的持久化控制面。
 * 数据持久化在 Mos 自身的分布式 KVDB（dleveldb 系统命名空间），与在线工人心跳及任务账本闭环联动。
 */
import { cancelTask, deleteRecord, getRecord, listWorkers, putRecord, scanRecordKeys } from "./client.ts";
import type { MosEnv } from "./env.ts";
import { systemNamespace } from "./namespace.ts";
import type { Node } from "./place.ts";
import {
  evaluateRtFirmwareRelease,
  planAlertPreemption,
  reconcileServices,
  type RtFirmwareRelease,
  type RtReleaseAuditResult,
  type ServiceInstance,
  type ServiceReconcilePlan,
  type ServiceSpec,
  type ShipAlertLevel,
} from "./service-reconcile.ts";
import { nodeFromWorker } from "./task-placement.ts";
import type { TaskRecord } from "./task-record.ts";

export type ShipAlertState = {
  level: ShipAlertLevel;
  reason: string;
  updatedBy: string;
  updatedAt: string;
  lastHealedCount?: number;
  lastScaledDownCount?: number;
  lastPreemptedCount?: number;
};

export type RtReleaseRecord = {
  id: string;
  version: string;
  slot: "A" | "B";
  approvers: string[];
  approved: boolean;
  reason?: string;
  matchedRtNodes: number;
  by: string;
  at: string;
};

export type ServiceStoreDeps = {
  getRecord(key: string): Promise<string | null>;
  putRecord(key: string, value: string): Promise<void>;
  deleteRecord(key: string): Promise<void>;
  scanKeys(prefix: string): Promise<string[]>;
  listOnlineNodes(): Promise<Node[]>;
  listRunningTasks?(): Promise<TaskRecord[]>;
  cancelTask?(jobId: string): Promise<void>;
  audit?(entry: { action: string; target: string; ok: boolean; detail?: Record<string, unknown>; error?: string }): Promise<void>;
  now?: () => string;
};

const SPEC_PREFIX = "service/spec/";
const STATE_PREFIX = "service/state/";
const RT_RELEASE_PREFIX = "rt/release/";
const ALERT_KEY = "fleet/alert-level";

export function isValidAlertLevel(v: unknown): v is ShipAlertLevel {
  return v === "normal" || v === "yellow" || v === "red-alert";
}

export function cleanServiceName(raw: string): string {
  const name = raw.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name)) {
    throw new Error("服务名只能包含字母、数字、点、下划线和短横线，且长度 1-64");
  }
  return name;
}

export function cleanServiceNamespace(raw: string): string {
  const ns = raw.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,63}$/.test(ns) || ns.includes("..")) {
    throw new Error("服务命名空间不合法");
  }
  return ns;
}

function specKey(ns: string, name: string): string {
  return `${SPEC_PREFIX}${encodeURIComponent(ns)}/${encodeURIComponent(name)}`;
}

function stateKey(ns: string, name: string): string {
  return `${STATE_PREFIX}${encodeURIComponent(ns)}/${encodeURIComponent(name)}`;
}

/** 飞船标准 6 大统一管控长驻业务服务预设（适配 3 节点真机到 3,000 节点舰队）。 */
export function starshipServicePresets(defaultReplicas = 2): ServiceSpec[] {
  const r = Math.max(1, Math.min(12, Math.round(defaultReplicas)));
  const half = Math.max(1, Math.ceil(r / 2));
  return [
    {
      name: "wms-inventory",
      namespace: "ns/logistics",
      replicas: r,
      stateful: true,
      criticality: "essential",
      program: { name: "wms-inventory-svc", os: "linux", arch: "any", runtimeProfile: "service", resources: { cpu: 1, memoryMiB: 256 } },
    },
    {
      name: "crew-equipment-alloc",
      namespace: "ns/crew-med",
      replicas: r,
      stateful: true,
      criticality: "essential",
      program: { name: "crew-alloc-svc", os: "linux", arch: "any", runtimeProfile: "service", resources: { cpu: 1, memoryMiB: 256 } },
    },
    {
      name: "medical-ehr",
      namespace: "ns/crew-med",
      replicas: half,
      stateful: true,
      criticality: "essential",
      program: { name: "medical-ehr-svc", os: "linux", arch: "any", runtimeProfile: "service", resources: { cpu: 1, memoryMiB: 256 } },
    },
    {
      name: "ship-comms-gw",
      namespace: "ns/command",
      replicas: r,
      criticality: "mission-critical",
      program: { name: "ship-comms-svc", os: "linux", arch: "any", runtimeProfile: "service", resources: { cpu: 1, memoryMiB: 128 } },
    },
    {
      name: "command-console",
      namespace: "ns/command",
      replicas: half,
      criticality: "mission-critical",
      program: { name: "command-console-svc", os: "linux", arch: "any", runtimeProfile: "service", resources: { cpu: 1, memoryMiB: 256 } },
    },
    {
      name: "science-model-hub",
      namespace: "ns/science",
      replicas: half,
      criticality: "sheddable",
      alertReplicas: { "red-alert": 0 },
      program: { name: "science-hub-svc", os: "linux", arch: "any", runtimeProfile: "service", resources: { cpu: 1, memoryMiB: 256 } },
    },
  ];
}

export function createKvServiceStoreDeps(
  env: MosEnv,
  namespace: string,
  extra: Pick<ServiceStoreDeps, "listRunningTasks" | "audit"> = {},
): ServiceStoreDeps {
  const sysNs = systemNamespace(namespace);
  return {
    getRecord: (key) => getRecord(env, sysNs, key),
    putRecord: (key, value) => putRecord(env, sysNs, key, value),
    deleteRecord: (key) => deleteRecord(env, sysNs, key),
    scanKeys: (prefix) => scanRecordKeys(env, sysNs, prefix),
    listOnlineNodes: async () => {
      const workers = await listWorkers(env).catch(() => []);
      return workers
        .map((w) => nodeFromWorker(w))
        .filter((n): n is Node => n !== null);
    },
    cancelTask: async (jobId) => {
      await cancelTask(env, jobId);
    },
    listRunningTasks: extra.listRunningTasks,
    audit: extra.audit,
  };
}

export async function readAlertState(deps: ServiceStoreDeps): Promise<ShipAlertState> {
  const raw = await deps.getRecord(ALERT_KEY).catch(() => null);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<ShipAlertState>;
      if (isValidAlertLevel(parsed.level)) {
        return {
          level: parsed.level,
          reason: typeof parsed.reason === "string" ? parsed.reason : "",
          updatedBy: typeof parsed.updatedBy === "string" ? parsed.updatedBy : "system",
          updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
          lastHealedCount: parsed.lastHealedCount,
          lastScaledDownCount: parsed.lastScaledDownCount,
          lastPreemptedCount: parsed.lastPreemptedCount,
        };
      }
    } catch {
      // fall through
    }
  }
  return {
    level: "normal",
    reason: "常规巡航状态",
    updatedBy: "system",
    updatedAt: (deps.now ?? (() => new Date().toISOString()))(),
  };
}

export async function listServiceSpecs(deps: ServiceStoreDeps): Promise<ServiceSpec[]> {
  const keys = await deps.scanKeys(SPEC_PREFIX).catch(() => []);
  const rows = await Promise.all(keys.map((k) => deps.getRecord(k).catch(() => null)));
  const out: ServiceSpec[] = [];
  for (const raw of rows) {
    if (!raw) continue;
    try {
      out.push(JSON.parse(raw) as ServiceSpec);
    } catch {
      // skip corrupt record
    }
  }
  return out.sort((a, b) => `${a.namespace}/${a.name}`.localeCompare(`${b.namespace}/${b.name}`));
}

export async function listServiceInstances(deps: ServiceStoreDeps): Promise<ServiceInstance[]> {
  const keys = await deps.scanKeys(STATE_PREFIX).catch(() => []);
  const rows = await Promise.all(keys.map((k) => deps.getRecord(k).catch(() => null)));
  const out: ServiceInstance[] = [];
  for (const raw of rows) {
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as { instances?: ServiceInstance[] };
      if (Array.isArray(parsed.instances)) out.push(...parsed.instances);
    } catch {
      // skip
    }
  }
  return out;
}

export async function upsertServiceSpec(deps: ServiceStoreDeps, spec: ServiceSpec, actor = "ops"): Promise<ServiceSpec> {
  const clean: ServiceSpec = {
    ...spec,
    name: cleanServiceName(spec.name),
    namespace: cleanServiceNamespace(spec.namespace || "mos"),
    replicas: Math.max(0, Math.min(256, Math.round(Number(spec.replicas) || 1))),
    criticality: spec.criticality || "normal",
    program: {
      ...spec.program,
      name: spec.program?.name?.trim() || `${spec.name.trim()}-svc`,
      os: spec.program?.os?.trim() || "linux",
      arch: spec.program?.arch?.trim() || "any",
      runtimeProfile: "service",
    },
  };
  await deps.putRecord(specKey(clean.namespace, clean.name), JSON.stringify(clean));
  await deps.audit?.({
    action: "service.upsert",
    target: `service/${clean.namespace}/${clean.name}`,
    ok: true,
    detail: { by: actor, replicas: clean.replicas, stateful: Boolean(clean.stateful), criticality: clean.criticality },
  });
  return clean;
}

export async function removeServiceSpec(deps: ServiceStoreDeps, namespace: string, name: string, actor = "ops"): Promise<void> {
  const ns = cleanServiceNamespace(namespace);
  const clean = cleanServiceName(name);
  await Promise.all([
    deps.deleteRecord(specKey(ns, clean)).catch(() => undefined),
    deps.deleteRecord(stateKey(ns, clean)).catch(() => undefined),
  ]);
  await deps.audit?.({
    action: "service.delete",
    target: `service/${ns}/${clean}`,
    ok: true,
    detail: { by: actor },
  });
}

export async function reconcileAndPersistServices(
  deps: ServiceStoreDeps,
  opts: { alertLevel?: ShipAlertLevel; actor?: string } = {},
): Promise<{ alert: ShipAlertState; plan: ServiceReconcilePlan; onlineNodes: number }> {
  const [alert, specs, current, nodes] = await Promise.all([
    readAlertState(deps),
    listServiceSpecs(deps),
    listServiceInstances(deps),
    deps.listOnlineNodes(),
  ]);
  const effectiveLevel = opts.alertLevel ?? alert.level;
  const plan = reconcileServices(specs, current, nodes, effectiveLevel);
  const now = (deps.now ?? (() => new Date().toISOString()))();

  // 仅在有副本变更（拉起/自愈/降载）或首次持久化时回写 KV，避免后台周期巡检产生无意义的写放大
  if (plan.actions.length > 0 || current.length === 0) {
    const bySvc = new Map<string, ServiceInstance[]>();
    for (const inst of plan.nextInstances) {
      const k = stateKey(inst.namespace, inst.service);
      const arr = bySvc.get(k) ?? [];
      arr.push(inst);
      bySvc.set(k, arr);
    }
    await Promise.all(
      specs.map((s) => {
        const k = stateKey(s.namespace, s.name);
        return deps.putRecord(k, JSON.stringify({ updatedAt: now, instances: bySvc.get(k) ?? [] }));
      }),
    );
  }

  if (plan.actions.length > 0) {
    await deps.audit?.({
      action: "service.reconcile",
      target: `fleet/${effectiveLevel}`,
      ok: plan.totalUnschedulable === 0,
      detail: {
        by: opts.actor ?? "reconciler",
        desired: plan.totalDesired,
        afterHealthy: plan.totalAfterHealthy,
        healed: plan.totalHealed,
        scaledDown: plan.totalScaledDown,
        unschedulable: plan.totalUnschedulable,
      },
    });
  }

  return { alert, plan, onlineNodes: nodes.length };
}

/** 切换全舰警戒等级，自动触发服务扩缩容/自愈 + Red Alert 跨部门低优任务抢占。 */
export async function transitionAlertLevel(
  deps: ServiceStoreDeps,
  input: { level: ShipAlertLevel; reason?: string; actor: string; dryRun?: boolean; preemptLimit?: number },
): Promise<{
  alert: ShipAlertState;
  plan: ServiceReconcilePlan;
  preemptedIds: string[];
  protectedUntouched: boolean;
}> {
  if (!isValidAlertLevel(input.level)) {
    throw new Error("警戒等级只能是 normal、yellow 或 red-alert");
  }
  const now = (deps.now ?? (() => new Date().toISOString()))();
  const [specs, current, nodes, runningTasks] = await Promise.all([
    listServiceSpecs(deps),
    listServiceInstances(deps),
    deps.listOnlineNodes(),
    deps.listRunningTasks ? deps.listRunningTasks().catch(() => [] as TaskRecord[]) : Promise.resolve([] as TaskRecord[]),
  ]);

  const plan = reconcileServices(specs, current, nodes, input.level);
  const victims = input.level === "red-alert"
    ? planAlertPreemption(
        "red-alert",
        {
          jobId: `alert-red-${Date.now().toString(36)}`,
          namespace: "ns/combat",
          priority: -20,
          limit: input.preemptLimit ?? 16,
        },
        runningTasks,
      )
    : [];

  const preemptedIds: string[] = [];
  if (!input.dryRun) {
    // 1. 取消被 Red Alert 抢占的低优先级批处理任务
    if (deps.cancelTask) {
      for (const victim of victims) {
        try {
          await deps.cancelTask(victim.id);
          preemptedIds.push(victim.id);
        } catch {
          // 忽略已结束任务
        }
      }
    } else {
      for (const victim of victims) preemptedIds.push(victim.id);
    }

    // 2. 持久化新服务状态
    const bySvc = new Map<string, ServiceInstance[]>();
    for (const inst of plan.nextInstances) {
      const k = stateKey(inst.namespace, inst.service);
      const arr = bySvc.get(k) ?? [];
      arr.push(inst);
      bySvc.set(k, arr);
    }
    await Promise.all(
      specs.map((s) => {
        const k = stateKey(s.namespace, s.name);
        return deps.putRecord(k, JSON.stringify({ updatedAt: now, instances: bySvc.get(k) ?? [] }));
      }),
    );

    // 3. 持久化新警戒等级状态
    const nextAlert: ShipAlertState = {
      level: input.level,
      reason: input.reason?.trim() || (input.level === "red-alert" ? "全舰红色警戒" : input.level === "yellow" ? "警戒戒备" : "恢复常规巡航"),
      updatedBy: input.actor,
      updatedAt: now,
      lastHealedCount: plan.totalHealed,
      lastScaledDownCount: plan.totalScaledDown,
      lastPreemptedCount: preemptedIds.length,
    };
    await deps.putRecord(ALERT_KEY, JSON.stringify(nextAlert));
    await deps.audit?.({
      action: "fleet.alert",
      target: `fleet/${input.level}`,
      ok: true,
      detail: {
        by: input.actor,
        reason: nextAlert.reason,
        healed: plan.totalHealed,
        scaledDown: plan.totalScaledDown,
        preempted: preemptedIds.length,
      },
    });
    return {
      alert: nextAlert,
      plan,
      preemptedIds,
      protectedUntouched: victims.every((v) => !["ns/eclss", "ns/crew-med", "ns/gnc", "ns/propulsion"].includes(v.namespace)),
    };
  }

  return {
    alert: {
      level: input.level,
      reason: input.reason?.trim() || "(预演)",
      updatedBy: input.actor,
      updatedAt: now,
      lastHealedCount: plan.totalHealed,
      lastScaledDownCount: plan.totalScaledDown,
      lastPreemptedCount: victims.length,
    },
    plan,
    preemptedIds: victims.map((v) => v.id),
    protectedUntouched: victims.every((v) => !["ns/eclss", "ns/crew-med", "ns/gnc", "ns/propulsion"].includes(v.namespace)),
  };
}

export async function listRtReleases(deps: ServiceStoreDeps): Promise<RtReleaseRecord[]> {
  const keys = await deps.scanKeys(RT_RELEASE_PREFIX).catch(() => []);
  const rows = await Promise.all(keys.map((k) => deps.getRecord(k).catch(() => null)));
  const out: RtReleaseRecord[] = [];
  for (const raw of rows) {
    if (!raw) continue;
    try {
      out.push(JSON.parse(raw) as RtReleaseRecord);
    } catch {
      // skip
    }
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

export async function verifyAndRecordRtRelease(
  deps: ServiceStoreDeps,
  release: RtFirmwareRelease,
  actor: string,
  targetRtNodes?: Node[],
): Promise<{ result: RtReleaseAuditResult; record: RtReleaseRecord }> {
  const nodes = targetRtNodes ?? (await deps.listOnlineNodes()).filter((n) =>
    (n.taints ?? []).some((t) => t.key === "rt-deterministic") || n.os === "rtos",
  );
  // 若当前普通集群没有物理 RTOS 控台，也允许对 1 台模拟硬实时节点做策略预检
  const evalNodes: Node[] = nodes.length > 0
    ? nodes
    : [{
        id: "rt-sim-bridge-01",
        zone: "bay-01",
        os: "rtos",
        arch: "rad750",
        wasm: false,
        taints: [{ key: "rt-deterministic", effect: "NoExecute" }],
      }];
  const result = evaluateRtFirmwareRelease(release, evalNodes);
  const now = (deps.now ?? (() => new Date().toISOString()))();
  const id = release.id?.trim() || `rt-${Date.now().toString(36)}`;
  const record: RtReleaseRecord = {
    id,
    version: release.version,
    slot: release.slot,
    approvers: release.approvers,
    approved: result.approved,
    reason: result.reason,
    matchedRtNodes: result.matchedRtNodes,
    by: actor,
    at: now,
  };
  await deps.putRecord(`${RT_RELEASE_PREFIX}${encodeURIComponent(id)}`, JSON.stringify(record));
  await deps.audit?.({
    action: "rt.release.verify",
    target: `rt/${id}`,
    ok: result.approved,
    detail: { by: actor, version: release.version, slot: release.slot, approvers: release.approvers, matchedRtNodes: result.matchedRtNodes },
    ...(result.approved ? {} : { error: result.reason }),
  });
  return { result, record };
}

export type ReconcilerStatus = {
  enabled: boolean;
  intervalSec: number;
  runs: number;
  totalHealed: number;
  lastRunAt: string | null;
  lastDesired: number;
  lastHealthy: number;
  lastUnschedulable: number;
  lastError: string | null;
};

/**
 * 后台自治长驻服务巡检循环：不重叠执行，检测到节点离线/排空自动跨区自愈，无变更时不产生多余 KV 写入。
 */
export function startServiceReconciler(
  makeDeps: () => ServiceStoreDeps,
  opts: { intervalSec?: number; actor?: string } = {},
) {
  const intervalSec = opts.intervalSec === undefined ? 15 : Math.max(0, Math.round(opts.intervalSec));
  const state: ReconcilerStatus = {
    enabled: intervalSec > 0,
    intervalSec,
    runs: 0,
    totalHealed: 0,
    lastRunAt: null,
    lastDesired: 0,
    lastHealthy: 0,
    lastUnschedulable: 0,
    lastError: null,
  };
  let inflight = false;
  let stopped = false;

  const tick = async () => {
    if (inflight || stopped) return;
    inflight = true;
    try {
      const deps = makeDeps();
      const specs = await listServiceSpecs(deps);
      state.runs += 1;
      state.lastRunAt = (deps.now ?? (() => new Date().toISOString()))();
      if (specs.length === 0) {
        state.lastDesired = 0;
        state.lastHealthy = 0;
        state.lastUnschedulable = 0;
        state.lastError = null;
        return;
      }
      const { plan } = await reconcileAndPersistServices(deps, { actor: opts.actor ?? "auto-reconciler" });
      state.totalHealed += plan.totalHealed;
      state.lastDesired = plan.totalDesired;
      state.lastHealthy = plan.totalAfterHealthy;
      state.lastUnschedulable = plan.totalUnschedulable;
      state.lastError = null;
    } catch (err) {
      state.lastError = err instanceof Error ? err.message : String(err);
    } finally {
      inflight = false;
    }
  };

  let timer: ReturnType<typeof setInterval> | null = null;
  if (intervalSec > 0) {
    timer = setInterval(() => void tick(), intervalSec * 1000);
    timer.unref?.();
  }

  return {
    status: (): ReconcilerStatus => ({ ...state }),
    trigger: () => tick(),
    stop: () => {
      stopped = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
  };
}
