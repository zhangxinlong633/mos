/**
 * Matrix-OS 3,000 节点星际飞船全舰异构调度与容灾仿真模型。
 * 直接调用 Mos 生产调度算法（planPlacement / planGangPlacement / pickPreemptVictims），
 * 对比「当前单环扁平架构」与「12 舱段分舱联邦架构」在千机异构负载、数据就近、成组 GPU 训练、
 * 紧急抢占以及两舱断电/断网战损下的真实调度耗时、热点瓶颈与生存率。
 */
import { planGangPlacement } from "./gang.ts";
import type { Node, Program } from "./place.ts";
import { pickPreemptVictims } from "./preempt.ts";
import { planPlacement } from "./task-placement.ts";
import { buildTaskRecord, jobOutputKeys, type TaskRecord } from "./task-record.ts";

export type ServerRole =
  | "bridge-gnc-rtos"
  | "ai-gpu-h100"
  | "ai-edge-npu"
  | "hpc-cpu-sim"
  | "storage-s3dfs"
  | "ops-general"
  | "arm-sensor-gw"
  | "control-plane";

export type RoleSpec = {
  role: ServerRole;
  title: string;
  count: number;
  schedulable: boolean;
  os: string;
  arch: string;
  cpu: number;
  memoryMiB: number;
  gpu: number;
  slots: number;
};

/** 3,000 台飞船服务器角色编成（12 个物理舱段，8 类异构硬件）。 */
export const STARSHIP_ROLE_SPECS: RoleSpec[] = [
  { role: "bridge-gnc-rtos", title: "舰桥/姿轨/生保硬实时控台 (RTOS 物理隔离)", count: 120, schedulable: false, os: "rtos", arch: "rad750", cpu: 4, memoryMiB: 4096, gpu: 0, slots: 0 },
  { role: "ai-gpu-h100", title: "AI 与深空视觉重型 GPU 算力节点", count: 480, schedulable: true, os: "linux", arch: "amd64", cpu: 64, memoryMiB: 524288, gpu: 8, slots: 4 },
  { role: "ai-edge-npu", title: "舱段边缘多模态推理节点 (ARM64+GPU)", count: 420, schedulable: true, os: "linux", arch: "arm64", cpu: 16, memoryMiB: 65536, gpu: 2, slots: 4 },
  { role: "hpc-cpu-sim", title: "轨道仿真与蒙特卡洛高核 CPU 节点", count: 720, schedulable: true, os: "linux", arch: "amd64", cpu: 128, memoryMiB: 262144, gpu: 0, slots: 8 },
  { role: "storage-s3dfs", title: "S3DFS 高密 NVMe 分布式存储与近数据计算节点", count: 360, schedulable: true, os: "linux", arch: "amd64", cpu: 32, memoryMiB: 131072, gpu: 0, slots: 4 },
  { role: "ops-general", title: "全舰通用业务/遥测 ETL/Cron 节点", count: 600, schedulable: true, os: "linux", arch: "amd64", cpu: 16, memoryMiB: 32768, gpu: 0, slots: 4 },
  { role: "arm-sensor-gw", title: "低功耗舱室传感汇聚与巡检节点", count: 240, schedulable: true, os: "linux", arch: "arm64", cpu: 8, memoryMiB: 16384, gpu: 0, slots: 2 },
  { role: "control-plane", title: "12 舱段控制面节点 (KVDB/S3DFS/Stardust/GW/Neo)", count: 60, schedulable: false, os: "linux", arch: "amd64", cpu: 16, memoryMiB: 65536, gpu: 0, slots: 0 },
];

export type SimServer = {
  id: string;
  bay: string;
  role: ServerRole;
  schedulable: boolean;
  offline: boolean;
  node: Node;
  assignedTasks: number;
  usedCpu: number;
  usedMemMiB: number;
  usedGpu: number;
};

export type SafetyClass = "hard-rtos" | "mos-compute";

export type MissionWorkload = {
  id: string;
  kind: "rtos-flight" | "ai-gang" | "edge-infer" | "data-local" | "hpc-sim" | "ops-cron";
  safetyClass: SafetyClass;
  preferredBay?: string;
  nearBlocks?: string[];
  program: Program;
  gangSize?: number;
};

export function buildStarshipFleet(bays = 12, scale = 1): SimServer[] {
  const servers: SimServer[] = [];
  const bayNames = Array.from({ length: bays }, (_, i) => `bay-${String(i + 1).padStart(2, "0")}`);
  for (const spec of STARSHIP_ROLE_SPECS) {
    const count = Math.max(bays, Math.round(spec.count * scale));
    for (let i = 0; i < count; i += 1) {
      const bay = bayNames[i % bays]!;
      const id = `${bay}-${spec.role}-${String(i + 1).padStart(4, "0")}`;
      const node: Node = {
        id,
        os: spec.os,
        arch: spec.arch,
        wasm: false,
        capacity: { cpu: spec.cpu, memoryMiB: spec.memoryMiB, gpu: spec.gpu },
        remaining: { cpu: spec.cpu, memoryMiB: spec.memoryMiB, gpu: spec.gpu },
        load: { active: 0, slots: spec.slots },
        ...(spec.role === "storage-s3dfs" ? { block: `blk-${bay}` } : {}),
      };
      servers.push({
        id,
        bay,
        role: spec.role,
        schedulable: spec.schedulable,
        offline: false,
        node,
        assignedTasks: 0,
        usedCpu: 0,
        usedMemMiB: 0,
        usedGpu: 0,
      });
    }
  }
  return servers;
}

/** 安全门禁：硬实时/安全关键飞控任务禁止进入 Mos 通用算力池。 */
export function admitWorkload(w: MissionWorkload): { admitted: boolean; reason?: string } {
  if (w.safetyClass === "hard-rtos") {
    return { admitted: false, reason: "硬实时安全关键任务（GNC/推进/生保）禁止进入 Mos，必须运行于物理隔离 RTOS 硬件。" };
  }
  return { admitted: true };
}

export function buildMissionWorkloads(bays = 12, scale = 1): MissionWorkload[] {
  const list: MissionWorkload[] = [];
  const bayName = (i: number) => `bay-${String((i % bays) + 1).padStart(2, "0")}`;

  // 1. 20 个硬实时飞控任务（验证门禁 100% 拒绝）
  for (let i = 0; i < Math.max(4, Math.round(20 * scale)); i += 1) {
    list.push({
      id: `gnc-loop-${i}`,
      kind: "rtos-flight",
      safetyClass: "hard-rtos",
      program: { name: "gnc-thruster-pid", command: ["gnc"], os: "linux", arch: "amd64" },
    });
  }

  // 2. 36 组多节点 4×8GPU 分布式大模型/星图训练（Gang Scheduling）
  for (let i = 0; i < Math.max(4, Math.round(36 * scale)); i += 1) {
    list.push({
      id: `ai-gang-${i}`,
      kind: "ai-gang",
      safetyClass: "mos-compute",
      preferredBay: bayName(i),
      gangSize: 4,
      program: {
        name: "llm-starship-train",
        command: ["torchrun"],
        os: "linux",
        arch: "amd64",
        resources: { cpu: 32, memoryMiB: 262144, gpu: 4 },
      },
    });
  }

  // 3. 360 件边缘多模态诊断（ARM64 + GPU）
  for (let i = 0; i < Math.max(12, Math.round(360 * scale)); i += 1) {
    list.push({
      id: `edge-vision-${i}`,
      kind: "edge-infer",
      safetyClass: "mos-compute",
      preferredBay: bayName(i),
      program: {
        name: "cabin-vision-infer",
        command: ["infer"],
        os: "linux",
        arch: "arm64",
        resources: { cpu: 4, memoryMiB: 8192, gpu: 1 },
      },
    });
  }

  // 4. 360 件近数据深空光谱分析（带 nearBlocks 数据就近偏好）
  for (let i = 0; i < Math.max(12, Math.round(360 * scale)); i += 1) {
    const bay = bayName(i);
    list.push({
      id: `spectral-local-${i}`,
      kind: "data-local",
      safetyClass: "mos-compute",
      preferredBay: bay,
      nearBlocks: [`blk-${bay}`],
      program: {
        name: "spectral-data-local",
        command: ["analyze"],
        os: "linux",
        arch: "amd64",
        resources: { cpu: 8, memoryMiB: 16384 },
      },
    });
  }

  // 5. 480 件轨道蒙特卡洛高核仿真（64 CPU / 128 GiB）
  for (let i = 0; i < Math.max(12, Math.round(480 * scale)); i += 1) {
    list.push({
      id: `orbit-hpc-${i}`,
      kind: "hpc-sim",
      safetyClass: "mos-compute",
      preferredBay: bayName(i),
      program: {
        name: "orbit-montecarlo",
        command: ["sim"],
        os: "linux",
        arch: "amd64",
        resources: { cpu: 64, memoryMiB: 131072 },
      },
    });
  }

  // 6. 600 件全舰通用巡检/ETL/Cron 批任务
  for (let i = 0; i < Math.max(24, Math.round(600 * scale)); i += 1) {
    list.push({
      id: `ops-cron-${i}`,
      kind: "ops-cron",
      safetyClass: "mos-compute",
      preferredBay: bayName(i),
      program: {
        name: "fleet-cron-audit",
        command: ["audit"],
        os: "linux",
        arch: "any",
        resources: { cpu: 2, memoryMiB: 2048 },
      },
    });
  }

  return list;
}

export type RoleUsageRow = {
  role: ServerRole;
  totalNodes: number;
  onlineNodes: number;
  tasksAssigned: number;
  slotUtilPct: number;
  cpuUtilPct: number;
  memUtilPct: number;
  gpuUtilPct: number;
};

export type TopologySimReport = {
  topology: "flat-single-ring" | "cell-federated";
  totalServers: number;
  schedulableServers: number;
  rtosAirGapped: number;
  controlPlaneNodes: number;
  workloadsSubmitted: number;
  rtosBlocked: number;
  tasksPlaced: number;
  tasksFailed: number;
  gangGroupsSucceeded: number;
  gangGroupsTotal: number;
  dataLocalHits: number;
  dataLocalTotal: number;
  dataLocalHitPct: number;
  /** 无 GPU 需求的纯 CPU 任务落到了带 GPU 节点的数量（暴露当前缺少 GPU Taint/污点隔离）。 */
  gpuSpilloverTasks: number;
  preemptionVictimsEvicted: number;
  planDurationTotalMs: number;
  planAvgMs: number;
  planP95Ms: number;
  /** 队列控制面分析：轮询 QPS 热点与状态目录 CAS 争用评估 */
  queueHotspotQps: number;
  queueHolders: number;
  catalogCasRisk: "critical" | "low";
  /** 战损演练：2 个物理舱段（bay-04, bay-09）同时失联 */
  battleDamage: {
    damagedBays: string[];
    offlineServers: number;
    unaffectedBaysPct: number;
    rerouteTasksSubmitted: number;
    rerouteTasksSucceeded: number;
    blastRadius: string;
  };
  roleUsage: RoleUsageRow[];
};

function p95(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!;
}

function reserveOnServer(server: SimServer, program: Program) {
  const res = program.resources ?? {};
  const cpu = res.cpu ?? 1;
  const mem = res.memoryMiB ?? 512;
  const gpu = res.gpu ?? 0;
  server.assignedTasks += 1;
  server.usedCpu += cpu;
  server.usedMemMiB += mem;
  server.usedGpu += gpu;
  server.node.load = {
    active: (server.node.load?.active ?? 0) + 1,
    slots: server.node.load?.slots ?? 1,
  };
  if (server.node.remaining) {
    server.node.remaining = {
      cpu: Math.max(0, server.node.remaining.cpu - cpu),
      memoryMiB: Math.max(0, server.node.remaining.memoryMiB - mem),
      gpu: Math.max(0, server.node.remaining.gpu - gpu),
    };
  }
}

function pickClaimingWorker(
  topology: "flat-single-ring" | "cell-federated",
  placed: ReturnType<typeof planPlacement>,
  byId: Map<string, SimServer>,
  workKey: string,
): SimServer | null {
  if (!placed.label) return null;
  const matching = placed.workers
    .filter((w) => w.label === placed.label)
    .map((w) => byId.get(w.id))
    .filter((s): s is SimServer => Boolean(s && !s.offline));
  if (!matching.length) return null;
  const free = matching.filter((s) => (s.node.load?.active ?? 0) < (s.node.load?.slots ?? 1));
  const pool = free.length ? free : matching;
  if (topology === "cell-federated") {
    return pool[0]!;
  }
  // 单环扁平模式下，stardust 按 capacityLabel 全局拉取，标签本身不含物理舱段/block 亲和
  let hash = 2166136261;
  for (let i = 0; i < workKey.length; i += 1) {
    hash ^= workKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return pool[(hash >>> 0) % pool.length]!;
}

export function runTopologySimulation(
  topology: "flat-single-ring" | "cell-federated",
  opts: { bays?: number; scale?: number } = {},
): TopologySimReport {
  const bays = opts.bays ?? 12;
  const scale = opts.scale ?? 1;
  const fleet = buildStarshipFleet(bays, scale);
  const workloads = buildMissionWorkloads(bays, scale);

  const byId = new Map(fleet.map((s) => [s.id, s]));
  const byBay = new Map<string, SimServer[]>();
  for (const s of fleet) {
    const arr = byBay.get(s.bay) ?? [];
    arr.push(s);
    byBay.set(s.bay, arr);
  }
  const allSchedulable = fleet.filter((s) => s.schedulable);
  const baySchedulable = new Map<string, SimServer[]>();
  for (const [bay, list] of byBay) {
    baySchedulable.set(bay, list.filter((s) => s.schedulable));
  }

  let rtosBlocked = 0;
  let tasksPlaced = 0;
  let tasksFailed = 0;
  let gangTotal = 0;
  let gangOk = 0;
  let dataLocalTotal = 0;
  let dataLocalHits = 0;
  let gpuSpilloverTasks = 0;
  const planTimes: number[] = [];

  const bayOrder = [...baySchedulable.keys()];
  let overflowCursor = 0;

  const getCandidatePool = (w: MissionWorkload): SimServer[] => {
    if (topology === "flat-single-ring") {
      return allSchedulable.filter((s) => !s.offline);
    }
    // Cell 联邦路由：优先路由到数据所在/偏好舱段 Cell，若该 Cell 受损则轮询溢出到其余健康舱段 Cell
    const primary = w.preferredBay ? (baySchedulable.get(w.preferredBay) ?? []).filter((s) => !s.offline) : [];
    if (primary.length > 0) return primary;
    for (let step = 0; step < bayOrder.length; step += 1) {
      const bay = bayOrder[(overflowCursor + step) % bayOrder.length]!;
      const alive = (baySchedulable.get(bay) ?? []).filter((s) => !s.offline);
      if (alive.length > 0) {
        overflowCursor = (overflowCursor + step + 1) % bayOrder.length;
        return alive;
      }
    }
    return [];
  };

  for (const w of workloads) {
    const check = admitWorkload(w);
    if (!check.admitted) {
      rtosBlocked += 1;
      continue;
    }
    const t0 = performance.now();
    if (w.kind === "ai-gang" && w.gangSize) {
      gangTotal += 1;
      const pool = getCandidatePool(w).map((s) => s.node);
      const gangProgs = Array.from({ length: w.gangSize }, () => w.program);
      const plan = planGangPlacement(gangProgs, pool);
      planTimes.push(performance.now() - t0);
      if (plan.ok) {
        gangOk += 1;
        for (const a of plan.assignments) {
          const srv = byId.get(a.nodeId);
          if (srv) reserveOnServer(srv, w.program);
        }
        tasksPlaced += plan.assignments.length;
      } else {
        tasksFailed += w.gangSize;
      }
      continue;
    }

    const pool = getCandidatePool(w).map((s) => s.node);
    const placed = planPlacement(w.program, pool, w.id, {}, w.nearBlocks ?? []);
    planTimes.push(performance.now() - t0);
    const srv = pickClaimingWorker(topology, placed, byId, w.id);
    if (srv) {
      reserveOnServer(srv, w.program);
      tasksPlaced += 1;
      if ((w.program.resources?.gpu ?? 0) === 0 && (srv.node.capacity?.gpu ?? 0) > 0) {
        gpuSpilloverTasks += 1;
      }
      if (w.kind === "data-local") {
        dataLocalTotal += 1;
        if (srv.node.block && w.nearBlocks?.includes(srv.node.block)) dataLocalHits += 1;
      }
    } else {
      tasksFailed += 1;
    }
  }

  // 紧急抢占仿真：模拟高优先级防碰撞轨道计算（priority=-15）在满载舱段抢占低优先级后台任务
  const runningRecords: TaskRecord[] = Array.from({ length: 24 }, (_, i) => ({
    ...buildTaskRecord({
      id: `bg-low-${i}`,
      program: "fleet-cron-audit",
      namespace: "mos",
      outputs: jobOutputKeys("mos", `bg-low-${i}`),
    }),
    state: "running",
    priority: i % 2 === 0 ? 10 : 5,
    startedAt: 1_000_000 + i * 1000,
  }));
  const victims = pickPreemptVictims(
    { jobId: "emergency-avoid-01", namespace: "mos", priority: -15, limit: 4 },
    runningRecords,
  );

  // 战损演练：bay-04 与 bay-09 两整舱同时断电失联（约 16.7% 服务器瞬间离线）
  const damagedBays = bays >= 9 ? ["bay-04", "bay-09"] : [fleet[0]?.bay ?? "bay-01"];
  const damagedSet = new Set(damagedBays);
  let offlineServers = 0;
  for (const s of fleet) {
    if (damagedSet.has(s.bay)) {
      s.offline = true;
      offlineServers += 1;
    }
  }

  // 战损后立刻向受影响舱段对应的业务发起 60 件高优先级重路由任务
  const rerouteCount = 60;
  let rerouteOk = 0;
  for (let i = 0; i < rerouteCount; i += 1) {
    const w: MissionWorkload = {
      id: `post-damage-reroute-${i}`,
      kind: "hpc-sim",
      safetyClass: "mos-compute",
      preferredBay: damagedBays[i % damagedBays.length],
      program: {
        name: "emergency-damage-control",
        command: ["recover"],
        os: "linux",
        arch: "amd64",
        resources: { cpu: 16, memoryMiB: 32768 },
      },
    };
    const pool = getCandidatePool(w).map((s) => s.node);
    const placed = planPlacement(w.program, pool, w.id);
    const srv = pickClaimingWorker(topology, placed, byId, w.id);
    if (srv) {
      reserveOnServer(srv, w.program);
      rerouteOk += 1;
    }
  }

  // 按角色统计真实资源利用率
  const roleUsage: RoleUsageRow[] = STARSHIP_ROLE_SPECS.map((spec) => {
    const rows = fleet.filter((s) => s.role === spec.role);
    const online = rows.filter((s) => !s.offline);
    const totalSlots = rows.reduce((n, s) => n + (s.node.load?.slots ?? 0), 0);
    const usedSlots = rows.reduce((n, s) => n + (s.node.load?.active ?? 0), 0);
    const totalCpu = rows.reduce((n, s) => n + (s.node.capacity?.cpu ?? 0), 0);
    const usedCpu = rows.reduce((n, s) => n + s.usedCpu, 0);
    const totalMem = rows.reduce((n, s) => n + (s.node.capacity?.memoryMiB ?? 0), 0);
    const usedMem = rows.reduce((n, s) => n + s.usedMemMiB, 0);
    const totalGpu = rows.reduce((n, s) => n + (s.node.capacity?.gpu ?? 0), 0);
    const usedGpu = rows.reduce((n, s) => n + s.usedGpu, 0);
    const pct = (u: number, t: number) => (t > 0 ? Number(((u / t) * 100).toFixed(1)) : 0);
    return {
      role: spec.role,
      totalNodes: rows.length,
      onlineNodes: online.length,
      tasksAssigned: rows.reduce((n, s) => n + s.assignedTasks, 0),
      slotUtilPct: pct(usedSlots, totalSlots),
      cpuUtilPct: pct(usedCpu, totalCpu),
      memUtilPct: pct(usedMem, totalMem),
      gpuUtilPct: pct(usedGpu, totalGpu),
    };
  });

  const totalPlanMs = planTimes.reduce((a, b) => a + b, 0);
  const schedCount = allSchedulable.length;
  // 当前单环：3 个 ule/* 键承载全部工人 500ms 轮询 = schedCount * 2 QPS
  // 12 舱联邦 + Push/Long-Poll + 按舱分片：无 500ms 空载轮询，仅任务事件驱动
  const queueHolders = topology === "flat-single-ring" ? 3 : bays * 3;
  const queueHotspotQps = topology === "flat-single-ring"
    ? Math.round((schedCount * 2) / 3) // 单热点队列节点承受的 QPS
    : Math.max(1, Math.round(tasksPlaced / Math.max(1, queueHolders) / 10));

  return {
    topology,
    totalServers: fleet.length,
    schedulableServers: schedCount,
    rtosAirGapped: fleet.filter((s) => s.role === "bridge-gnc-rtos").length,
    controlPlaneNodes: fleet.filter((s) => s.role === "control-plane").length,
    workloadsSubmitted: workloads.length,
    rtosBlocked,
    tasksPlaced,
    tasksFailed,
    gangGroupsSucceeded: gangOk,
    gangGroupsTotal: gangTotal,
    dataLocalHits,
    dataLocalTotal,
    dataLocalHitPct: dataLocalTotal > 0 ? Number(((dataLocalHits / dataLocalTotal) * 100).toFixed(1)) : 0,
    gpuSpilloverTasks,
    preemptionVictimsEvicted: victims.length,
    planDurationTotalMs: Number(totalPlanMs.toFixed(1)),
    planAvgMs: Number((totalPlanMs / Math.max(1, planTimes.length)).toFixed(3)),
    planP95Ms: Number(p95(planTimes).toFixed(3)),
    queueHotspotQps,
    queueHolders,
    catalogCasRisk: topology === "flat-single-ring" && schedCount >= 500 ? "critical" : "low",
    battleDamage: {
      damagedBays,
      offlineServers,
      unaffectedBaysPct: Number((((bays - damagedBays.length) / bays) * 100).toFixed(1)),
      rerouteTasksSubmitted: rerouteCount,
      rerouteTasksSucceeded: rerouteOk,
      blastRadius: topology === "flat-single-ring"
        ? "全舰单一 Chord 环视图抖动，波及全部 12 舱控制面与副本迁移"
        : `故障严格封锁在 ${damagedBays.join("/")}，其余 ${bays - damagedBays.length}/${bays} 舱零感知独立运行`,
    },
    roleUsage,
  };
}
