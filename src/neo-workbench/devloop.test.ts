import { describe, expect, test } from "bun:test";
import {
  buildVerifyCommand,
  decideNextStep,
  extractErrorExcerpt,
  MAX_DEV_ROUNDS,
} from "./devloop.ts";

describe("buildVerifyCommand", () => {
  test("TypeScript 文件走 bun build 语法检查", () => {
    const cmd = buildVerifyCommand(["src/a.ts"]);
    expect(cmd).not.toBeNull();
    expect(cmd!.argv).toContain("bun");
    expect(cmd!.argv).toContain("build");
    expect(cmd!.argv).toContain("src/a.ts");
  });

  test("测试文件优先跑 bun test", () => {
    const cmd = buildVerifyCommand(["src/a.test.ts"]);
    expect(cmd!.argv).toContain("test");
    expect(cmd!.argv).toContain("src/a.test.ts");
  });

  test("Python 文件走 py_compile", () => {
    const cmd = buildVerifyCommand(["a.py"]);
    expect(cmd!.argv).toContain("py_compile");
  });

  test("没有可验证文件时返回 null", () => {
    expect(buildVerifyCommand(["README.md"])).toBeNull();
    expect(buildVerifyCommand([])).toBeNull();
  });

  test("多文件时逐个检查，命令里都带上", () => {
    const cmd = buildVerifyCommand(["src/a.ts", "src/b.ts"]);
    expect(cmd!.argv.filter((a) => a.endsWith(".ts"))).toHaveLength(2);
  });
});

describe("有配套测试时跑真测试而不是只查语法", () => {
  test("Python 源码旁有 test_x.py 就跑它", () => {
    const cmd = buildVerifyCommand(["var/work/a/fizz.py"], {
      existing: ["var/work/a/fizz.py", "var/work/a/test_fizz.py"],
    });
    expect(cmd!.argv).toEqual(["python3", "var/work/a/test_fizz.py"]);
    expect(cmd!.label).toContain("测试");
  });

  test("Python 也认 x_test.py 命名", () => {
    const cmd = buildVerifyCommand(["calc.py"], { existing: ["calc.py", "calc_test.py"] });
    expect(cmd!.argv).toEqual(["python3", "calc_test.py"]);
  });

  test("TypeScript 源码旁有同名 .test.ts 就跑 bun test", () => {
    const cmd = buildVerifyCommand(["src/place.ts"], {
      existing: ["src/place.ts", "src/place.test.ts"],
    });
    expect(cmd!.argv).toEqual(["bun", "test", "src/place.test.ts"]);
  });

  test("没有配套测试时退回语法检查", () => {
    const cmd = buildVerifyCommand(["src/place.ts"], { existing: ["src/place.ts"] });
    expect(cmd!.argv).toContain("build");
  });

  test("本次改动里就含测试文件时，跑改动的测试", () => {
    const cmd = buildVerifyCommand(["a.py", "test_a.py"], {
      existing: ["a.py", "test_a.py"],
    });
    expect(cmd!.argv).toEqual(["python3", "test_a.py"]);
  });

  test("测试文件优先于语法检查，即使同时改了源码", () => {
    const cmd = buildVerifyCommand(["lib.py", "test_lib.py"], {
      existing: ["lib.py", "test_lib.py"],
    });
    expect(cmd!.label).toContain("测试");
    expect(cmd!.argv).not.toContain("py_compile");
  });
});

describe("decideNextStep", () => {
  test("验证通过就结束", () => {
    const step = decideNextStep({ round: 1, verifyOk: true, error: "", changedFiles: ["a.ts"] });
    expect(step.kind).toBe("done");
  });

  test("验证失败且还有轮次就继续修", () => {
    const step = decideNextStep({ round: 1, verifyOk: false, error: "TS2345", changedFiles: ["a.ts"] });
    expect(step.kind).toBe("fix");
    expect(step.kind === "fix" ? step.feedback : "").toContain("TS2345");
  });

  test("轮次用尽就停下并说明原因", () => {
    const step = decideNextStep({
      round: MAX_DEV_ROUNDS,
      verifyOk: false,
      error: "boom",
      changedFiles: ["a.ts"],
    });
    expect(step.kind).toBe("give-up");
  });

  test("没改任何文件也算失败，不循环", () => {
    const step = decideNextStep({ round: 1, verifyOk: false, error: "", changedFiles: [] });
    expect(step.kind).toBe("give-up");
  });

  test("没有可验证命令时如实说未验证", () => {
    const step = decideNextStep({
      round: 1,
      verifyOk: null,
      error: "",
      changedFiles: ["README.md"],
    });
    expect(step.kind).toBe("done");
    expect(step.kind === "done" ? step.note : "").toContain("未验证");
  });
});

describe("extractErrorExcerpt", () => {
  test("截取错误关键行，丢掉无关噪音", () => {
    const raw = [
      "$ bun build a.ts",
      "Bundled 1 module",
      "error: Unexpected token at src/a.ts:12:5",
      "  const x = ;",
      "      ^",
      "",
    ].join("\n");
    const out = extractErrorExcerpt(raw);
    expect(out).toContain("Unexpected token");
    expect(out.length).toBeLessThanOrEqual(1200);
  });

  test("超长输出被截断", () => {
    const out = extractErrorExcerpt("error: " + "x".repeat(5000));
    expect(out.length).toBeLessThanOrEqual(1200);
  });

  test("没有错误行时返回尾部内容", () => {
    const out = extractErrorExcerpt("line1\nline2\nline3");
    expect(out).toContain("line3");
  });
});
