import { describe, expect, test } from "bun:test";
import { parseSlash, slashSuggestions, SLASH_COMMANDS } from "./commands.ts";

describe("parseSlash", () => {
  test("识别命令与参数", () => {
    expect(parseSlash("/task job_abc")).toEqual({ name: "task", args: ["job_abc"], raw: "/task job_abc" });
  });

  test("无参数命令", () => {
    expect(parseSlash("/status")?.name).toBe("status");
    expect(parseSlash("/status")?.args).toEqual([]);
  });

  test("普通文本不是命令", () => {
    expect(parseSlash("看看值班")).toBeNull();
    expect(parseSlash("")).toBeNull();
    expect(parseSlash("路径 /status 在中间")).toBeNull();
  });

  test("首尾空白容错，聊天里常带尾空格", () => {
    expect(parseSlash("  /status  ")?.name).toBe("status");
  });

  test("绝对路径不当命令", () => {
    expect(parseSlash("/usr/local/bin")).toBeNull();
    expect(parseSlash("/etc/hosts")).toBeNull();
  });

  test("不认识的命令也解析出来，由调用方给提示", () => {
    const parsed = parseSlash("/nope a b");
    expect(parsed?.name).toBe("nope");
    expect(parsed?.args).toEqual(["a", "b"]);
  });

  test("多余空白被折叠", () => {
    expect(parseSlash("/submit   programs/echo.json  ")?.args).toEqual(["programs/echo.json"]);
  });
});

describe("slashSuggestions", () => {
  test("空前缀返回全部", () => {
    expect(slashSuggestions("/").length).toBe(SLASH_COMMANDS.length);
  });

  test("按前缀过滤", () => {
    const names = slashSuggestions("/ta").map((c) => c.name);
    expect(names).toContain("tasks");
    expect(names).toContain("task");
    expect(names).not.toContain("audit");
  });

  test("每个命令都写了说明", () => {
    for (const cmd of SLASH_COMMANDS) {
      expect(cmd.description.length).toBeGreaterThan(0);
      expect(cmd.usage.startsWith("/")).toBe(true);
    }
  });
});
