/** 统一值班视图里的任务运行时与账货用语。 */

export function jobRuntimePhrase(status: string | undefined | null): string {
  if (status === "queued") return "等候中";
  if (status === "running") return "运行中";
  if (status === "succeeded") return "已完成";
  if (status === "failed") return "失败";
  if (status === "cancelled") return "已取消";
  if (status === "rejected") return "被拒绝";
  return "状态不明";
}

export function summarizeJob(job: {
  id?: string;
  status?: string;
  program?: string | { name?: string } | null;
  shell?: string | null;
  command?: string[] | null;
}): string {
  const id = job.id ?? "?";
  const program = typeof job.program === "string"
    ? job.program
    : job.program && typeof job.program === "object"
      ? (job.program.name ?? "")
      : "";
  const what = program
    || (typeof job.shell === "string" && job.shell ? job.shell : "")
    || (Array.isArray(job.command) ? job.command.join(" ") : "")
    || "一项工作";
  return `${id}  ${what}  ${jobRuntimePhrase(job.status)}`;
}

export function cargoLine(input: {
  record: boolean;
  result: boolean;
  files: number;
  filesOk: number;
}): string {
  if (!input.record) return "尚无任务记录";
  if (input.result && (input.files === 0 || input.filesOk === input.files)) {
    return "账货可读";
  }
  return "结果或业务文件未齐";
}
