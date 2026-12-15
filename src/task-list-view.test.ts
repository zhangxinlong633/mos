import { describe, expect, test } from "bun:test";
import { formatTaskListSummary, jobDisplayName } from "./task-list-view.ts";

describe("task-list-view", () => {
  test("jobDisplayName prefers label then command", () => {
    expect(jobDisplayName({ label: "demo", command: ["echo", "ok"] })).toBe("demo");
    expect(jobDisplayName({ command: ["echo", "ok"] })).toBe("echo ok");
    expect(jobDisplayName({ program: { name: "programs/echo.json" } })).toBe("programs/echo.json");
  });

  test("formatTaskListSummary is short lines not JSON", () => {
    const text = formatTaskListSummary({
      jobs: [
        { id: "job_a", status: "succeeded", command: ["echo", "ok"] },
        { id: "job_b", status: "cancelled", command: ["echo", "ok"] },
      ],
    });
    expect(text).toContain("共 2 条");
    expect(text).toContain("job_a · succeeded · echo ok");
    expect(text).not.toContain('"idempotencyKey"');
    expect(text).not.toMatch(/^\s*\{/);
  });

  test("统一状态优先于 stardust 原文，未核实不写成完成", () => {
    const text = formatTaskListSummary({
      jobs: [
        { id: "job_c", status: "succeeded", state: "verifying", verified: false, verifyReasons: ["结果对象缺失或为空"] },
        { id: "job_d", status: "succeeded", state: "succeeded", verified: true },
      ],
    });
    expect(text).toContain("job_c · 核对结果中（结果对象缺失或为空）");
    expect(text).toContain("job_d · 已完成并核实");
  });
});
