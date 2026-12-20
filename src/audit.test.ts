import { describe, expect, test } from "bun:test";
import { auditKey, buildAuditEntry, formatAuditLine, sortAuditEntries } from "./audit.ts";

describe("审计记录", () => {
  test("键按时间排序，同一毫秒也有序", () => {
    const a = auditKey({ now: 1_700_000_000_000, seq: 0 });
    const b = auditKey({ now: 1_700_000_000_000, seq: 1 });
    const c = auditKey({ now: 1_700_000_000_001, seq: 0 });
    expect(a < b).toBe(true);
    expect(b < c).toBe(true);
    expect(a.startsWith("audit/")).toBe(true);
  });

  test("条目记下谁在什么时候做了什么，结果如何", () => {
    const entry = buildAuditEntry({
      actor: "neo",
      action: "task.submit",
      target: "task/job_1",
      ok: true,
      namespace: "mos",
      detail: { program: "echo" },
      now: 1_700_000_000_000,
    });
    expect(entry.actor).toBe("neo");
    expect(entry.action).toBe("task.submit");
    expect(entry.target).toBe("task/job_1");
    expect(entry.ok).toBe(true);
    expect(entry.namespace).toBe("mos");
    expect(entry.detail).toEqual({ program: "echo" });
    expect(entry.at).toBe(1_700_000_000_000);
  });

  test("失败也留痕，并写出原因", () => {
    const entry = buildAuditEntry({
      actor: "operator",
      action: "task.cancel",
      target: "task/job_2",
      ok: false,
      namespace: "mos",
      error: "任务已结束",
      now: 5,
    });
    expect(entry.ok).toBe(false);
    expect(entry.error).toBe("任务已结束");
  });

  test("同一时刻的条目按 key 稳定排序", () => {
    const entries = [
      buildAuditEntry({ actor: "a", action: "x", target: "t2", ok: true, namespace: "mos", now: 10 }),
      buildAuditEntry({ actor: "a", action: "x", target: "t1", ok: true, namespace: "mos", now: 9 }),
    ];
    const sorted = sortAuditEntries(entries);
    expect(sorted[0]?.at).toBe(9);
  });

  test("一行摘要能直接给值班看", () => {
    const entry = buildAuditEntry({
      actor: "neo",
      action: "file.handoff",
      target: "files/a.txt",
      ok: true,
      namespace: "mos",
      now: 1_700_000_000_000,
    });
    const line = formatAuditLine(entry);
    expect(line).toContain("neo");
    expect(line).toContain("file.handoff");
    expect(line).toContain("files/a.txt");
    expect(line).toContain("成功");
  });

  test("记下动作发生在哪个节点", () => {
    const entry = buildAuditEntry({
      actor: "neo",
      action: "task.submit",
      target: "task/1",
      ok: true,
      namespace: "mos",
      node: "gpu-07",
      now: 1_700_000_000_000,
    });
    expect(entry.node).toBe("gpu-07");
    expect(formatAuditLine(entry)).toContain("@gpu-07");
  });
});
