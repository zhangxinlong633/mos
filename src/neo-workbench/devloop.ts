/**
 * 受控的代码开发循环。
 *
 * Neo 本体也能调 write_file，但它会在一个宽泛的仓库里反复 list_dir / 读大文件，
 * 轮次全花在“摸清仓库”上，正经文件反而没写出来。
 * 这里把它缩小成：明确的目标 + 明确的相关文件 → 出整文件 → 本地验证 → 带着错误再修。
 */

export const MAX_DEV_ROUNDS = 4;
const EXCERPT_LIMIT = 1200;

export type VerifyCommand = {
  argv: string[];
  /** 给人看的说明，例如「bun build 语法检查」。 */
  label: string;
};

/**
 * 按改动文件挑一条验证命令。只做确定能跑的检查，不猜项目脚手架。
 *
 * 关键：只要改动旁边有配套测试，就跑真测试而不是只查语法——
 * 语法通过不等于逻辑对，跑测试才可能暴露真错误，Neo 才有机会自我纠错。
 */
export function buildVerifyCommand(
  paths: string[],
  opts: { existing?: string[] } = {},
): VerifyCommand | null {
  const pool = opts.existing && opts.existing.length > 0 ? opts.existing : paths;
  const tests = pickTestFiles(paths, pool);
  if (tests.length > 0) {
    const pyTests = tests.filter((p) => p.endsWith(".py"));
    if (pyTests.length > 0 && pyTests.length === tests.length) {
      return { argv: ["python3", ...pyTests], label: "python 跑配套测试" };
    }
    if (pyTests.length > 0) {
      return { argv: ["python3", ...pyTests], label: "python 跑配套测试" };
    }
    return { argv: ["bun", "test", ...tests], label: "bun test 跑配套测试" };
  }

  const tsFiles = paths.filter((p) => /\.(ts|tsx|mts|cts)$/.test(p));
  if (tsFiles.length > 0) {
    return { argv: ["bun", "build", "--target", "bun", ...tsFiles], label: "bun build 语法与导入检查" };
  }
  const pyFiles = paths.filter((p) => p.endsWith(".py"));
  if (pyFiles.length > 0) {
    return { argv: ["python3", "-m", "py_compile", ...pyFiles], label: "py_compile 语法检查" };
  }
  return null;
}

/**
 * 找出与改动文件配对的测试文件。
 * - 改动本身就是测试文件 → 直接跑它
 * - 改动是源码 → 找同名 test_<name> / <name>_test / <name>.test / <name>.spec
 */
function pickTestFiles(changed: string[], pool: string[]): string[] {
  const existing = new Set(pool);
  const out = new Set<string>();
  const isTest = (p: string) => /(^|\/)test_[^/]+\.py$|_test\.py$|\.(test|spec)\.[cm]?[jt]sx?$/.test(p);

  for (const file of changed) {
    if (isTest(file)) {
      out.add(file);
      continue;
    }
    const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/") + 1) : "";
    const base = file.slice(dir.length);

    if (base.endsWith(".py")) {
      const stem = base.slice(0, -3);
      for (const cand of [`${dir}test_${stem}.py`, `${dir}${stem}_test.py`]) {
        if (existing.has(cand)) out.add(cand);
      }
      continue;
    }
    const m = base.match(/^(.*)\.([cm]?[jt]sx?)$/);
    if (m) {
      const stem = m[1]!;
      const ext = m[2]!;
      for (const cand of [`${dir}${stem}.test.${ext}`, `${dir}${stem}.spec.${ext}`]) {
        if (existing.has(cand)) out.add(cand);
      }
    }
  }
  return [...out];
}

export type NextStep =
  | { kind: "done"; note: string }
  | { kind: "fix"; feedback: string }
  | { kind: "give-up"; reason: string };

export function decideNextStep(input: {
  round: number;
  /** null 表示没找到可用的验证命令。 */
  verifyOk: boolean | null;
  error: string;
  changedFiles: string[];
}): NextStep {
  if (input.changedFiles.length === 0) {
    return { kind: "give-up", reason: "模型没有产出任何文件改动" };
  }
  if (input.verifyOk === true) {
    return { kind: "done", note: "验证通过" };
  }
  if (input.verifyOk === null) {
    return { kind: "done", note: "改动已写入，但没有可用的自动验证（未验证）" };
  }
  if (input.round >= MAX_DEV_ROUNDS) {
    return {
      kind: "give-up",
      reason: `已经修了 ${MAX_DEV_ROUNDS} 轮仍未通过：${input.error.slice(0, 200)}`,
    };
  }
  return {
    kind: "fix",
    feedback: [
      "上一版改动没有通过验证，请只修这个问题，重新给出受影响的整文件。",
      `【验证输出】\n${input.error}`,
    ].join("\n\n"),
  };
}

/** 把验证输出压成模型能用的短片段：优先留错误行。 */
export function extractErrorExcerpt(raw: string): string {
  const lines = raw.split("\n").filter((l) => l.trim().length > 0);
  const errorish = lines.filter((l) => /error|failed|cannot|expected|unexpected|TS\d+|SyntaxError|Traceback|assert/i.test(l));
  const picked = errorish.length > 0 ? errorish.slice(0, 12) : lines.slice(-8);
  const text = picked.join("\n");
  // 省略号也算长度，整段不超过 EXCERPT_LIMIT。
  return text.length > EXCERPT_LIMIT ? `${text.slice(0, EXCERPT_LIMIT - 1)}…` : text;
}
