import { describe, expect, test } from "bun:test";
import {
  applyEdits,
  buildCodeMessages,
  captureOriginals,
  filesFromGoal,
  lineDiff,
  parseEdits,
  previewEditsFrom,
  restoreOriginals,
  safeResolve,
} from "./coder.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

describe("safeResolve", () => {
  test("仓库内相对路径可解析", () => {
    expect(safeResolve("/repo", "src/a.ts")).toBe("/repo/src/a.ts");
  });

  test("开发工作区 var/work 允许写入", () => {
    expect(safeResolve("/repo", "var/work/fizz/fizz.py")).toBe("/repo/var/work/fizz/fizz.py");
  });

  test("活着的数据目录不允许写", () => {
    expect(safeResolve("/repo", "var/record/x")).toBeNull();
    expect(safeResolve("/repo", "var/s3dfs/block/x")).toBeNull();
  });

  test("拒绝越界路径", () => {
    expect(safeResolve("/repo", "../etc/passwd")).toBeNull();
    expect(safeResolve("/repo", "/etc/passwd")).toBeNull();
    expect(safeResolve("/repo", "src/../../x")).toBeNull();
  });

  test("拒绝 .git 内部", () => {
    expect(safeResolve("/repo", ".git/config")).toBeNull();
  });
});

describe("parseEdits", () => {
  test("解析 JSON 里的整文件改动", () => {
    const text = JSON.stringify({
      summary: "加一条匹配",
      edits: [{ path: "src/a.ts", content: "export const a = 1;\n" }],
    });
    const parsed = parseEdits(text);
    expect(parsed.summary).toBe("加一条匹配");
    expect(parsed.edits).toHaveLength(1);
    expect(parsed.edits[0]?.path).toBe("src/a.ts");
  });

  test("容忍 ```json 代码围栏", () => {
    const text = "```json\n" + JSON.stringify({ summary: "x", edits: [] }) + "\n```";
    expect(parseEdits(text).summary).toBe("x");
  });

  test("容忍前后废话", () => {
    const text = "好的，改动如下：\n" + JSON.stringify({ summary: "y", edits: [] }) + "\n以上。";
    expect(parseEdits(text).summary).toBe("y");
  });

  test("坏 JSON 抛错，不静默返回空", () => {
    expect(() => parseEdits("这不是 JSON")).toThrow();
  });

  test("缺 edits 字段按空处理", () => {
    const parsed = parseEdits(JSON.stringify({ summary: "只有说明" }));
    expect(parsed.edits).toEqual([]);
  });

  test("丢弃越界路径的改动", () => {
    const text = JSON.stringify({
      summary: "x",
      edits: [
        { path: "../evil.ts", content: "bad" },
        { path: "ok.ts", content: "good" },
      ],
    });
    const parsed = parseEdits(text, "/repo");
    expect(parsed.edits.map((e) => e.path)).toEqual(["ok.ts"]);
    expect(parsed.rejected).toEqual(["../evil.ts"]);
  });
});

describe("filesFromGoal", () => {
  test("认出目标里提到的仓库文件", () => {
    const files = filesFromGoal("给 src/place.ts 的 fits 加一条 darwin 分支，顺便看 programs/echo.json");
    expect(files).toContain("src/place.ts");
    expect(files).toContain("programs/echo.json");
  });

  test("不误抓绝对路径与无扩展名", () => {
    expect(filesFromGoal("/etc/hosts 和 src/ 都不是文件")).toEqual([]);
  });

  test("去重", () => {
    expect(filesFromGoal("src/a.ts 和 src/a.ts")).toEqual(["src/a.ts"]);
  });
});

describe("buildCodeMessages", () => {
  test("带上目标、规则与文件内容", () => {
    const msgs = buildCodeMessages({
      goal: "把 echo 改成输出 hi",
      files: [{ path: "src/a.ts", content: "export const a = 1;" }],
      rules: "只用 TypeScript。",
    });
    expect(msgs[0]?.role).toBe("system");
    expect(msgs[0]?.content).toContain("整文件");
    expect(msgs[1]?.content).toContain("把 echo 改成输出 hi");
    expect(msgs[1]?.content).toContain("src/a.ts");
    expect(msgs[1]?.content).toContain("只用 TypeScript。");
  });

  test("没有文件时也说明可新建", () => {
    const msgs = buildCodeMessages({ goal: "新建一个文件", files: [] });
    expect(msgs[1]?.content).toContain("新建");
  });
});

describe("captureOriginals / restoreOriginals", () => {
  test("记录原内容并在失败时还原", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mos-orig-"));
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "a.ts"), "old-a\n");
    const originals = await captureOriginals(dir, ["src/a.ts", "src/new.ts"]);
    expect(originals.get("src/a.ts")).toBe("old-a\n");
    expect(originals.get("src/new.ts")).toBeNull();

    await applyEdits(dir, [
      { path: "src/a.ts", content: "new-a\n" },
      { path: "src/new.ts", content: "brand new\n" },
    ]);
    expect(fs.readFileSync(path.join(dir, "src", "a.ts"), "utf8")).toBe("new-a\n");
    expect(fs.existsSync(path.join(dir, "src", "new.ts"))).toBe(true);

    await restoreOriginals(dir, originals);
    expect(fs.readFileSync(path.join(dir, "src", "a.ts"), "utf8")).toBe("old-a\n");
    expect(fs.existsSync(path.join(dir, "src", "new.ts"))).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("还原时会清掉因此产生的空目录", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mos-orig-"));
    const originals = await captureOriginals(dir, ["deep/nested/b.ts"]);
    await applyEdits(dir, [{ path: "deep/nested/b.ts", content: "x\n" }]);
    await restoreOriginals(dir, originals);
    expect(fs.existsSync(path.join(dir, "deep", "nested"))).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("lineDiff", () => {
  test("能标出新增与删除", () => {
    const diff = lineDiff("a\nb\n", "a\nc\n");
    expect(diff.filter((d) => d.kind === "add").map((d) => d.text)).toContain("c");
    expect(diff.filter((d) => d.kind === "del").map((d) => d.text)).toContain("b");
  });
});

describe("previewEditsFrom", () => {
  test("用改动前的内容当基线，不因已临时落盘而显示 +0", () => {
    const originals = new Map<string, string | null>([
      ["fizz.py", null],
      ["a.ts", "old\n"],
    ]);
    const previews = previewEditsFrom(originals, [
      { path: "fizz.py", content: "print(1)\nprint(2)\n" },
      { path: "a.ts", content: "new\n" },
    ]);
    expect(previews[0]?.exists).toBe(false);
    expect(previews[0]?.added).toBeGreaterThan(0);
    expect(previews[1]?.exists).toBe(true);
    expect(previews[1]?.added).toBe(1);
    expect(previews[1]?.removed).toBe(1);
  });
});

describe("applyEdits", () => {
  test("写入改动并可重复执行", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mos-code-"));
    const changed = await applyEdits(dir, [{ path: "a/b.ts", content: "export const b = 2;\n" }]);
    expect(changed).toEqual(["a/b.ts"]);
    expect(fs.readFileSync(path.join(dir, "a/b.ts"), "utf8")).toBe("export const b = 2;\n");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("越界改动被跳过", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mos-code-"));
    const changed = await applyEdits(dir, [{ path: "../evil.ts", content: "x" }]);
    expect(changed).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
