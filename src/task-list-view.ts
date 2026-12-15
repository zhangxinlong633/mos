import { taskStateLine } from "./status-view.ts";
import type { MosTaskState } from "./task-state.ts";

export function jobDisplayName(job: {
  program?: unknown;
  command?: string[] | null;
  shell?: string | null;
  label?: string | null;
}): string {
  if (typeof job.label === "string" && job.label.trim()) return job.label.trim();
  if (typeof job.program === "string" && job.program) return job.program;
  if (job.program && typeof job.program === "object" && "name" in job.program) {
    const name = (job.program as { name?: unknown }).name;
    if (typeof name === "string" && name) return name;
  }
  if (Array.isArray(job.command) && job.command.length) return job.command.join(" ");
  if (typeof job.shell === "string" && job.shell) return job.shell;
  return "—";
}

export function formatTaskListSummary(
  listed: { jobs?: unknown[] },
  opts?: { limit?: number },
): string {
  const limit = Math.max(1, Math.min(50, opts?.limit ?? 20));
  const jobs = Array.isArray(listed.jobs) ? listed.jobs : [];
  const lines = [
    `命名空间任务列表：共 ${jobs.length} 条（展示最多 ${limit}）`,
    "格式：id · 状态 · 名称",
  ];
  for (const raw of jobs.slice(0, limit)) {
    const j = (raw && typeof raw === "object" ? raw : {}) as {
      id?: string;
      status?: string;
      state?: MosTaskState;
      verified?: boolean;
      verifyReasons?: string[];
      program?: unknown;
      command?: string[] | null;
      shell?: string | null;
      label?: string | null;
    };
    const state = j.state
      ? taskStateLine({
        state: j.state,
        verified: j.verified === true,
        verifyReasons: j.verifyReasons,
      })
      : (j.status || "—");
    lines.push(`- ${j.id || "—"} · ${state} · ${jobDisplayName(j)}`);
  }
  if (jobs.length > limit) lines.push(`…另有 ${jobs.length - limit} 条未列出`);
  if (!jobs.length) lines.push("- （暂无任务）");
  return lines.join("\n");
}
