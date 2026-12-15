import { describe, expect, test } from "bun:test";
import { cargoLine, jobRuntimePhrase, summarizeJob, taskStateLine } from "./status-view.ts";

describe("jobRuntimePhrase", () => {
  test("运行时状态用语", () => {
    expect(jobRuntimePhrase("queued")).toBe("等候中");
    expect(jobRuntimePhrase("running")).toBe("运行中");
    expect(jobRuntimePhrase("succeeded")).toBe("已完成");
    expect(jobRuntimePhrase("failed")).toBe("失败");
    expect(jobRuntimePhrase("cancelled")).toBe("已取消");
    expect(jobRuntimePhrase("timeout")).toBe("状态不明");
  });
});

describe("summarizeJob", () => {
  test("带上编号、程序与运行时状态", () => {
    const line = summarizeJob({
      id: "job_1",
      status: "running",
      program: "copy-file",
      command: ["sh", "-c", "echo"],
    });
    expect(line).toContain("job_1");
    expect(line).toContain("copy-file");
    expect(line).toContain("运行中");
  });

  test("有统一状态时以它为准，不照抄 stardust 原文", () => {
    const line = summarizeJob({
      id: "job_2",
      status: "succeeded",
      state: "verifying",
      program: "copy-file",
    });
    expect(line).toContain("核对结果中");
    expect(line).not.toContain("已完成");
  });
});

describe("cargoLine", () => {
  test("说明账货是否可读", () => {
    expect(cargoLine({ record: true, result: true, files: 1, filesOk: 1 })).toContain("账货可读");
    expect(cargoLine({ record: false, result: false, files: 0, filesOk: 0 })).toContain("尚无任务记录");
    expect(cargoLine({ record: true, result: false, files: 1, filesOk: 0 })).toContain("结果或业务文件未齐");
  });
});

describe("taskStateLine", () => {
  test("已核实才算已完成", () => {
    expect(taskStateLine({ state: "succeeded", verified: true })).toContain("已完成并核实");
  });

  test("没核实不写成完成", () => {
    const line = taskStateLine({ state: "succeeded", verified: false });
    expect(line).toContain("未核实");
  });

  test("核对中写出缺什么", () => {
    const line = taskStateLine({
      state: "verifying",
      verified: false,
      verifyReasons: ["结果对象缺失或为空"],
    });
    expect(line).toContain("核对结果中");
    expect(line).toContain("结果对象缺失");
  });

  test("失败与取消照原义", () => {
    expect(taskStateLine({ state: "failed", verified: false })).toBe("失败");
    expect(taskStateLine({ state: "cancelled", verified: false })).toBe("已取消");
  });
});
