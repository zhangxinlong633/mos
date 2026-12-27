/**
 * 生产全链路一键验收的判定与报告结构。
 * 把上线前和发布后必须核对的红线（门禁、mTLS 拒绝明文/无证、网关鉴权/防 SSRF/CORS、
 * 任务专用存储代理封死管理口、端到端任务与文件核实、以及性能与内存红线）收成一份可重复结果。
 */

export type VerifyGroup = "preflight" | "mtls" | "gateway" | "task" | "stability";

export type VerifyCheck = {
  id: string;
  group: VerifyGroup;
  title: string;
  ok: boolean;
  ms?: number;
  detail: string;
};

export type VerifySummary = {
  mode: "local" | "prod";
  ok: boolean;
  passed: number;
  failed: number;
  checks: VerifyCheck[];
};

export type StabilityLimits = {
  maxHealthMs: number;
  maxS3dfsRssMiB: number;
  maxRecordCpuPct: number;
};

export const DEFAULT_STABILITY_LIMITS: StabilityLimits = {
  maxHealthMs: 1500,
  maxS3dfsRssMiB: 2048,
  maxRecordCpuPct: 30,
};

export function summarizeChecks(mode: "local" | "prod", checks: VerifyCheck[]): VerifySummary {
  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.length - passed;
  return { mode, ok: failed === 0, passed, failed, checks };
}

export function evaluateStabilityChecks(
  obs: { healthMs?: number; s3dfsRssMiB?: number; recordCpuPct?: number },
  limits: StabilityLimits = DEFAULT_STABILITY_LIMITS,
): VerifyCheck[] {
  const out: VerifyCheck[] = [];
  if (obs.healthMs !== undefined) {
    out.push({
      id: "stability.health-ms",
      group: "stability",
      title: "s3dfs 健康响应延迟",
      ok: obs.healthMs <= limits.maxHealthMs,
      ms: obs.healthMs,
      detail: `${obs.healthMs} ms（阈值 ≤ ${limits.maxHealthMs} ms）`,
    });
  }
  if (obs.s3dfsRssMiB !== undefined) {
    out.push({
      id: "stability.s3dfs-rss",
      group: "stability",
      title: "s3dfs-api 内存占用",
      ok: obs.s3dfsRssMiB <= limits.maxS3dfsRssMiB,
      detail: `${Math.round(obs.s3dfsRssMiB)} MiB（阈值 ≤ ${limits.maxS3dfsRssMiB} MiB）`,
    });
  }
  if (obs.recordCpuPct !== undefined) {
    out.push({
      id: "stability.record-cpu",
      group: "stability",
      title: "记录库常驻 CPU",
      ok: obs.recordCpuPct <= limits.maxRecordCpuPct,
      detail: `${obs.recordCpuPct.toFixed(1)}%（阈值 ≤ ${limits.maxRecordCpuPct}%）`,
    });
  }
  return out;
}

export function formatVerifyReport(summary: VerifySummary): string {
  const head = `生产全链路验收（模式：${summary.mode}）  ${summary.ok ? "通过" : "未通过"}  通过 ${summary.passed} / 失败 ${summary.failed}`;
  const lines = summary.checks.map((c) => {
    const tag = c.ok ? "PASS" : "FAIL";
    const cost = c.ms !== undefined ? ` (${c.ms}ms)` : "";
    return `  [${tag}] [${c.group}] ${c.title}：${c.detail}${cost}`;
  });
  return [head, ...lines].join("\n");
}
