import { describe, expect, test } from "bun:test";
import { canTransition, foldStardustStatus, verifyCompletion } from "./task-state.ts";

describe("折叠 stardust 状态", () => {
  test("队列与运行映射到本方状态", () => {
    expect(foldStardustStatus("queued")).toBe("scheduled");
    expect(foldStardustStatus("running")).toBe("running");
  });

  test("未知状态不当成功", () => {
    expect(foldStardustStatus("whatever")).toBe("unknown");
    expect(foldStardustStatus(undefined)).toBe("unknown");
  });

  test("已结束状态保持原义", () => {
    expect(foldStardustStatus("succeeded")).toBe("verifying");
    expect(foldStardustStatus("failed")).toBe("failed");
    expect(foldStardustStatus("cancelled")).toBe("cancelled");
    expect(foldStardustStatus("rejected")).toBe("rejected");
  });
});

describe("状态流转", () => {
  test("不能从失败回到成功", () => {
    expect(canTransition("failed", "succeeded")).toBe(false);
  });

  test("校验通过才进成功", () => {
    expect(canTransition("verifying", "succeeded")).toBe(true);
    expect(canTransition("running", "succeeded")).toBe(false);
  });

  test("取消可从进行中发出", () => {
    expect(canTransition("running", "cancelled")).toBe(true);
    expect(canTransition("succeeded", "cancelled")).toBe(false);
  });
});

describe("完成校验", () => {
  test("退出码 0 且结果与文件都在才算成功", () => {
    const verdict = verifyCompletion({
      exitCode: 0,
      resultPresent: true,
      resultBytes: 12,
      filesExpected: 1,
      filesPresent: 1,
    });
    expect(verdict.state).toBe("succeeded");
    expect(verdict.verified).toBe(true);
    expect(verdict.reasons).toEqual([]);
  });

  test("只要业务文件齐了，空标准输出也算做完", () => {
    const verdict = verifyCompletion({
      exitCode: 0,
      resultPresent: false,
      resultBytes: 0,
      filesExpected: 1,
      filesPresent: 1,
    });
    expect(verdict.state).toBe("succeeded");
    expect(verdict.verified).toBe(true);
  });

  test("退出码 0 但既没结果也没文件，不报成功", () => {
    const verdict = verifyCompletion({
      exitCode: 0,
      resultPresent: false,
      resultBytes: 0,
      filesExpected: 0,
      filesPresent: 0,
    });
    expect(verdict.state).toBe("verifying");
    expect(verdict.verified).toBe(false);
    expect(verdict.reasons.join()).toContain("结果");
  });

  test("业务文件没齐不算成功", () => {
    const verdict = verifyCompletion({
      exitCode: 0,
      resultPresent: true,
      resultBytes: 5,
      filesExpected: 2,
      filesPresent: 1,
    });
    expect(verdict.state).toBe("verifying");
    expect(verdict.verified).toBe(false);
    expect(verdict.reasons.join()).toContain("文件");
  });

  test("非零退出码判失败", () => {
    const verdict = verifyCompletion({
      exitCode: 2,
      resultPresent: true,
      resultBytes: 3,
      filesExpected: 0,
      filesPresent: 0,
    });
    expect(verdict.state).toBe("failed");
    expect(verdict.reasons.join()).toContain("退出码");
  });

  test("没有退出码时留在核实中，不说成功", () => {
    const verdict = verifyCompletion({
      exitCode: null,
      resultPresent: true,
      resultBytes: 3,
      filesExpected: 0,
      filesPresent: 0,
    });
    expect(verdict.state).toBe("verifying");
    expect(verdict.verified).toBe(false);
  });
});
