import { describe, expect, test } from "bun:test";
import { evaluateStabilityChecks, formatVerifyReport, summarizeChecks } from "./e2e-verify.ts";

describe("生产全链路验收判定", () => {
  test("全部检查通过时汇总 ok=true", () => {
    const summary = summarizeChecks("prod", [
      { id: "a", group: "preflight", title: "门禁", ok: true, detail: "13/13" },
      { id: "b", group: "mtls", title: "明文拒绝", ok: true, detail: "rejected" },
    ]);
    expect(summary.ok).toBe(true);
    expect(summary.passed).toBe(2);
    expect(summary.failed).toBe(0);
    expect(formatVerifyReport(summary)).toContain("通过  通过 2 / 失败 0");
  });

  test("任一项失败即判定未通过", () => {
    const summary = summarizeChecks("prod", [
      { id: "a", group: "gateway", title: "SSRF", ok: true, detail: "403" },
      { id: "b", group: "task", title: "copy-file", ok: false, detail: "exit 56" },
    ]);
    expect(summary.ok).toBe(false);
    expect(summary.failed).toBe(1);
    expect(formatVerifyReport(summary)).toContain("[FAIL] [task] copy-file：exit 56");
  });

  test("稳定性阈值能及时拦住内存泄漏、健康变慢和记录库空转 CPU", () => {
    const okChecks = evaluateStabilityChecks({ healthMs: 25, s3dfsRssMiB: 180, recordCpuPct: 1.8 });
    expect(okChecks.every((c) => c.ok)).toBe(true);

    const badChecks = evaluateStabilityChecks({ healthMs: 4200, s3dfsRssMiB: 3200, recordCpuPct: 56.5 });
    expect(badChecks.map((c) => c.ok)).toEqual([false, false, false]);
  });
});
