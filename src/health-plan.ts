/** 把四部状态收成一条值班判断和修复建议。 */
export type PartHealth = {
  recordOk: boolean;
  storageOk: boolean;
  taskOk: boolean;
  queueOk: boolean;
  verifyFailed?: number;
  storageSlow?: boolean;
};

export function healthPlan(parts: PartHealth): { ok: boolean; summary: string; advice: string[] } {
  const advice: string[] = [];
  if (!parts.recordOk) advice.push("先查分布式 KVDB 是否在岗，记录读不到时不要提交。");
  if (!parts.storageOk) advice.push("先查分布式 S3DFS。文件业务未就绪时，交接和带文件的任务都会被拒绝。");
  if (parts.storageSlow && (parts.verifyFailed ?? 0) > 0) {
    advice.push("核实失败升高，同期文件业务偏慢，先查块节点磁盘和健康检查。");
  }
  if (!parts.taskOk) advice.push("任务 API 不在岗，提交和领取都会停。");
  if (!parts.queueOk) advice.push("本机队列口连不上，工人可能没起来。");
  if (!advice.length) return { ok: true, summary: "四部都在岗。", advice: [] };
  return { ok: false, summary: advice[0]!, advice };
}
