/**
 * 运行 3,000 台异构飞船服务器全舰调度仿真，对比「当前单环扁平 Mos」与「12 舱段分舱联邦 Mos」。
 * 用法：bun scripts/mos-starship-sim.ts [--scale 1] [--bays 12] [--json]
 */
import { runTopologySimulation, STARSHIP_ROLE_SPECS, type TopologySimReport } from "../src/starship-sim.ts";

function flagNum(name: string, fallback: number): number {
  const idx = process.argv.indexOf(name);
  if (idx < 0) return fallback;
  const v = Number(process.argv[idx + 1]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

const scale = flagNum("--scale", 1);
const bays = Math.max(2, Math.round(flagNum("--bays", 12)));
const asJson = process.argv.includes("--json");

const flat = runTopologySimulation("flat-single-ring", { bays, scale });
const federated = runTopologySimulation("cell-federated", { bays, scale });

if (asJson) {
  console.log(JSON.stringify({ flat, federated }, null, 2));
  process.exit(0);
}

const roleTitle = new Map(STARSHIP_ROLE_SPECS.map((r) => [r.role, r.title]));

function printReport(title: string, r: TopologySimReport) {
  console.log(`\n==================== ${title} ====================`);
  console.log(`服务器规模：总计 ${r.totalServers} 台（可调度算力/存储 ${r.schedulableServers} 台 · RTOS 物理隔离 ${r.rtosAirGapped} 台 · 控制面 ${r.controlPlaneNodes} 台）`);
  console.log(`任务调度：提交 ${r.workloadsSubmitted} 批 | RTOS 安全门禁拦截 ${r.rtosBlocked} 件 | 落点成功 ${r.tasksPlaced} 件 | 失败 ${r.tasksFailed} 件`);
  console.log(`高级调度：GPU 成组训练 ${r.gangGroupsSucceeded}/${r.gangGroupsTotal} 组成功 | 数据就近命中 ${r.dataLocalHits}/${r.dataLocalTotal} (${r.dataLocalHitPct}%) | 纯 CPU 误占 GPU 节点 ${r.gpuSpilloverTasks} 件`);
  console.log(
    `全船统一管控：硬实时签名双人审批纳管 ${r.unifiedControl.rtManagedNodes} 台（未授权硬污点拦截 ${r.unifiedControl.rtUnauthorizedBlocked} 台） | ` +
    `6 大长驻服务(WMS/人员设备/医疗/通讯/指挥/科研) 初始 ${r.unifiedControl.servicesInitialHealthy}/${r.unifiedControl.servicesInitialDesired} 副本`,
  );
  console.log(
    `Red Alert 联动：双舱战损后长驻服务自愈 ${r.unifiedControl.redAlertHealed} 副本至 ${r.unifiedControl.redAlertAfterHealthy}/${r.unifiedControl.redAlertDesired}（非关键科研自动降载 ${r.unifiedControl.redAlertScaledDown} 副本） | ` +
    `跨部门抢占科研/运维 ${r.unifiedControl.redAlertPreemptedCrossNs} 件（维生/医疗受保护=${r.unifiedControl.redAlertProtectedUntouched ? "是" : "否"}）`,
  );
  console.log(`算法耗时：总计 ${r.planDurationTotalMs} ms | 平均 ${r.planAvgMs} ms/次 | P95 ${r.planP95Ms} ms`);
  console.log(`控制面瓶颈：队列持有节点 ${r.queueHolders} 个 | 单热点队列 QPS ≈ ${r.queueHotspotQps} | 目录 CAS 争用风险：${r.catalogCasRisk === "critical" ? "高危（412 冲突风暴）" : "低（按舱分片隔离）"}`);
  console.log(`两舱战损演练：离线 ${r.battleDamage.damagedBays.join(", ")}（${r.battleDamage.offlineServers} 台） | 未受影响舱段 ${r.battleDamage.unaffectedBaysPct}% | 紧急重路由 ${r.battleDamage.rerouteTasksSucceeded}/${r.battleDamage.rerouteTasksSubmitted} 成功`);
  console.log(`爆炸半径：${r.battleDamage.blastRadius}`);
  console.log("\n各类异构服务器资源落点分布：");
  console.log("  角色                  台数(在线)    分配任务   槽位%    CPU%     内存%    GPU%");
  for (const row of r.roleUsage) {
    console.log(
      `  ${row.role.padEnd(20)} ${String(`${row.totalNodes}(${row.onlineNodes})`).padStart(10)} ${String(row.tasksAssigned).padStart(9)} ` +
      `${String(`${row.slotUtilPct}%`).padStart(7)} ${String(`${row.cpuUtilPct}%`).padStart(7)} ${String(`${row.memUtilPct}%`).padStart(8)} ${String(`${row.gpuUtilPct}%`).padStart(7)}  ${roleTitle.get(row.role) ?? ""}`,
    );
  }
}

console.log(`Matrix-OS 星际飞船全舰调度仿真（${bays} 物理舱段 · scale=${scale}）`);
printReport("模式 A：当前扁平单环架构 (Flat Single-Ring)", flat);
printReport("模式 B：12 舱段分舱联邦架构 (Cell-Federated + Sharded Push)", federated);

const speedup = flat.planDurationTotalMs > 0 && federated.planDurationTotalMs > 0
  ? (flat.planDurationTotalMs / federated.planDurationTotalMs).toFixed(1)
  : "—";
console.log(`\n>>> 对比结论：12 舱联邦比单环扁平调度算法提速 ${speedup}x，单点队列热点 QPS 从 ${flat.queueHotspotQps} 降至 ${federated.queueHotspotQps}，并将双舱战损爆炸半径从全舰收敛到 2/12 舱。`);
