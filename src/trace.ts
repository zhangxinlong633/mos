/** 一件任务从提交到核实共用一个追踪编号。 */
export function newTraceId(now = Date.now()): string {
  return `tr_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
