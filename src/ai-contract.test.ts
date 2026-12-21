import { describe, expect, test } from "bun:test";
import { isAiProgram, validateAiContract } from "./ai-contract.ts";

describe("AI 工作单合同校验", () => {
  test("普通程序不触发 AI 合同限制", () => {
    expect(isAiProgram({ name: "echo", command: ["echo", "ok"] })).toBe(false);
    expect(() => validateAiContract({ name: "echo", command: ["echo", "ok"] }, "mos")).not.toThrow();
  });

  test("allowNamespace 与目标命名空间不符时拒绝越权提交", () => {
    const prog = {
      name: "agent-job",
      model: "deepseek-chat",
      tools: ["mos_operate", "mos_status"],
      allowNamespace: "team-a",
      command: ["echo", "ok"],
    };
    expect(() => validateAiContract(prog, "team-a")).not.toThrow();
    expect(() => validateAiContract(prog, "mos")).toThrow(/只允许在命名空间 team-a/);
  });

  test("非法工具名或空模型名被拒绝", () => {
    expect(() =>
      validateAiContract({ name: "bad-tool", tools: ["rm -rf /"], command: ["true"] }, "mos"),
    ).toThrow(/非法工具名/);
    expect(() =>
      validateAiContract({ name: "bad-model", model: "   ", command: ["true"] }, "mos"),
    ).toThrow(/model 不能为空/);
  });
});
