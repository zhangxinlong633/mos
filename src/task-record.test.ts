import { describe, expect, test } from "bun:test";
import {
  buildTaskRecord,
  inferState,
  isVerified,
  jobOutputKeys,
  transitionTaskRecord,
  withCompletion,
  type TaskRecord,
} from "./task-record.ts";

describe("jobOutputKeys", () => {
  test("从任务对象拼出桶内日志与结果键", () => {
    expect(jobOutputKeys("mos", "job_1")).toEqual({
      bucket: "stardust",
      log: "ns/mos/jobs/job_1/log",
      result: "ns/mos/jobs/job_1/result",
    });
  });
});

describe("buildTaskRecord", () => {
  test("写入程序名、命名空间和输出对象键", () => {
    const record = buildTaskRecord({
      id: "job_1",
      program: "echo",
      namespace: "mos",
      inputs: [{ bucket: "files", key: "in.txt" }],
      outputs: jobOutputKeys("mos", "job_1"),
    });
    expect(record.id).toBe("job_1");
    expect(record.program).toBe("echo");
    expect(record.namespace).toBe("mos");
    expect(record.inputs).toEqual([{ bucket: "files", key: "in.txt" }]);
    expect(record.files).toEqual([]);
    expect(record.outputs.bucket).toBe("stardust");
    expect(record.outputs.result).toBe("ns/mos/jobs/job_1/result");
  });

  test("没有输入时 inputs 与 files 为空数组", () => {
    const record = buildTaskRecord({
      id: "job_2",
      program: "echo",
      namespace: "mos",
      outputs: jobOutputKeys("mos", "job_2"),
    });
    expect(record.inputs).toEqual([]);
    expect(record.files).toEqual([]);
  });

  test("可写下业务输出文件键", () => {
    const record = buildTaskRecord({
      id: "job_3",
      program: "copy-file",
      namespace: "mos",
      inputs: [{ bucket: "files", key: "a.txt" }],
      files: [{ bucket: "files", key: "b.txt" }],
      outputs: jobOutputKeys("mos", "job_3"),
    });
    expect(record.files).toEqual([{ bucket: "files", key: "b.txt" }]);
  });

  test("新提交带 submitted 状态、未核实、和提交时间", () => {
    const record = buildTaskRecord({
      id: "job_4",
      program: "echo",
      namespace: "mos",
      outputs: jobOutputKeys("mos", "job_4"),
      now: 1_700_000_000_000,
    });
    expect(record.state).toBe("submitted");
    expect(record.verified).toBe(false);
    expect(record.submittedAt).toBe(1_700_000_000_000);
    expect(record.exitCode).toBeNull();
  });

  test("等待别处的任务写成 scheduled", () => {
    const record = buildTaskRecord({
      id: "waiting-echo",
      program: "echo",
      namespace: "mos",
      node: "node-b",
      waiting: true,
      outputs: jobOutputKeys("mos", "waiting-echo"),
      now: 1_700_000_000_000,
    });
    expect(record.state).toBe("scheduled");
    expect(record.node).toBe("node-b");
  });
});

describe("状态流转", () => {
  const base = buildTaskRecord({
    id: "job_5",
    program: "copy-file",
    namespace: "mos",
    outputs: jobOutputKeys("mos", "job_5"),
    now: 1000,
  });

  test("允许 submitted → running", () => {
    const next = transitionTaskRecord(base, "running", { now: 2000 });
    expect(next?.state).toBe("running");
    expect(next?.startedAt).toBe(2000);
  });

  test("不允许 running 直接跳 succeeded", () => {
    const running = transitionTaskRecord(base, "running", { now: 2000 })!;
    expect(transitionTaskRecord(running, "succeeded")).toBeNull();
  });

  test("已失败的记录不会被改回成功", () => {
    const failed = transitionTaskRecord(
      transitionTaskRecord(base, "running", { now: 2000 })!,
      "failed",
      { now: 3000, lastError: "退出码 2" },
    )!;
    expect(failed.state).toBe("failed");
    expect(transitionTaskRecord(failed, "succeeded")).toBeNull();
  });

  test("结束时写入耗时", () => {
    const running = transitionTaskRecord(base, "running", { now: 2000 })!;
    const done = transitionTaskRecord(running, "failed", { now: 5000 })!;
    expect(done.finishedAt).toBe(5000);
    expect(done.durationMs).toBe(3000);
  });
});

describe("旧记录兼容", () => {
  test("没有 state 与 verified 的旧 GUI 记录按已核实处理", () => {
    const legacy: TaskRecord = {
      id: "gui_old",
      program: "gui-demo",
      namespace: "mos",
      inputs: [],
      files: [],
      outputs: { bucket: "stardust", log: "gui/gui_old/log", result: "gui/gui_old/result" },
      ui: { kind: "local", note: "本机会话" },
    };
    expect(inferState(legacy)).toBe("succeeded");
    expect(isVerified(legacy)).toBe(true);
  });

  test("旧的非 GUI 记录不推定已核实", () => {
    const legacy: TaskRecord = {
      id: "job_old",
      program: "echo",
      namespace: "mos",
      inputs: [],
      files: [],
      outputs: { bucket: "stardust", log: "l", result: "r" },
    };
    expect(isVerified(legacy)).toBe(false);
  });

  test("显式 false 优先于旧推定", () => {
    const record: TaskRecord = {
      id: "gui_new",
      program: "gui-demo",
      namespace: "mos",
      inputs: [],
      files: [],
      outputs: { bucket: "stardust", log: "l", result: "r" },
      ui: { kind: "local", note: "本机会话" },
      verified: false,
    };
    expect(isVerified(record)).toBe(false);
  });
});

describe("完成核实", () => {
  const base = buildTaskRecord({
    id: "job_6",
    program: "copy-file",
    namespace: "mos",
    outputs: jobOutputKeys("mos", "job_6"),
    now: 1000,
  });

  test("核实通过写 succeeded、verified、退出码与校验和", () => {
    const verifying = transitionTaskRecord(
      transitionTaskRecord(base, "running", { now: 2000 })!,
      "verifying",
      { now: 3000 },
    )!;
    const done = withCompletion(verifying, {
      exitCode: 0,
      verdict: { state: "succeeded", verified: true, reasons: [] },
      resultBytes: 12,
      resultChecksum: "sha256:abc",
      now: 4000,
    });
    expect(done.state).toBe("succeeded");
    expect(done.verified).toBe(true);
    expect(done.exitCode).toBe(0);
    expect(done.resultBytes).toBe(12);
    expect(done.resultChecksum).toBe("sha256:abc");
    expect(done.finishedAt).toBe(4000);
  });

  test("核实未过则留在 verifying 并记下原因", () => {
    const verifying = transitionTaskRecord(
      transitionTaskRecord(base, "running", { now: 2000 })!,
      "verifying",
      { now: 3000 },
    )!;
    const held = withCompletion(verifying, {
      exitCode: 0,
      verdict: { state: "verifying", verified: false, reasons: ["结果对象缺失或为空"] },
      resultBytes: 0,
      now: 4000,
    });
    expect(held.state).toBe("verifying");
    expect(held.verified).toBe(false);
    expect(held.verifyReasons).toEqual(["结果对象缺失或为空"]);
    expect(held.finishedAt).toBeUndefined();
  });
});
