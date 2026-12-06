import { describe, expect, test } from "bun:test";
import { buildTaskRecord, jobOutputKeys } from "./task-record.ts";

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
});
