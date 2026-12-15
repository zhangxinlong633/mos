/**
 * Neo 工作台的代码开发能力。
 *
 * 走 OpenAI 兼容接口（和 neo 用的是同一份 model 配置），让模型直接产出
 * 「整文件替换」而不是 diff：整文件省掉补丁上下文对不齐的失败，
 * 本地再算 diff 给人看。默认只出预览，必须显式确认才落盘。
 */
import path from "node:path";
import { readFile, mkdir, writeFile, rm, readdir, rmdir } from "node:fs/promises";
export type CodeFile = { path: string; content: string };

export type CodeEdit = { path: string; content: string };

export type ParsedEdits = {
  summary: string;
  edits: CodeEdit[];
  /** 被安全规则挡下的路径，供前端提示。 */
  rejected: string[];
};

/**
 * 禁区：版本库内部、依赖、以及活着的数据目录。
 * `var/work` 是正当的开发工作区，必须放行。
 */
const DENY_PREFIXES = [".git/", "node_modules/", ".neo/", "var/record/", "var/s3dfs/", "var/log/"];
const MAX_CONTENT = 400_000;

/**
 * 把模型给的路径解析成仓库内的绝对路径；越界或落在禁区就返回 null。
 */
export function safeResolve(root: string, rel: string): string | null {
  const cleaned = rel.trim().replace(/^\.\/+/, "");
  if (!cleaned || path.isAbsolute(cleaned)) return null;
  if (cleaned.split(/[\\/]/).includes("..")) return null;
  if (DENY_PREFIXES.some((p) => cleaned.startsWith(p))) return null;
  const abs = path.resolve(root, cleaned);
  const rootAbs = path.resolve(root);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) return null;
  return abs;
}

/** 从模型输出里抠出 JSON：容忍代码围栏和前后废话。 */
function extractJson(text: string): string {
  const fenced = text.match(/```(?:json)?\s*\n([\s\S]*?)\n```/);
  if (fenced?.[1]) return fenced[1].trim();
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last > first) return text.slice(first, last + 1);
  return text.trim();
}

export function parseEdits(text: string, root?: string): ParsedEdits {
  const raw = JSON.parse(extractJson(text)) as {
    summary?: unknown;
    edits?: unknown;
  };
  const summary = typeof raw.summary === "string" ? raw.summary.trim() : "";
  const list = Array.isArray(raw.edits) ? raw.edits : [];
  const edits: CodeEdit[] = [];
  const rejected: string[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const entry = item as { path?: unknown; content?: unknown };
    if (typeof entry.path !== "string" || typeof entry.content !== "string") continue;
    if (root && !safeResolve(root, entry.path)) {
      rejected.push(entry.path);
      continue;
    }
    // 大文件直接挡掉，避免把整份仓库塞进上下文。
    if (entry.content.length > MAX_CONTENT) {
      rejected.push(entry.path);
      continue;
    }
    edits.push({ path: entry.path.trim().replace(/^\.\/+/, ""), content: entry.content });
  }
  return { summary, edits, rejected };
}

/** 从目标描述里认出提到的仓库文件，自动读进来当上下文。 */
export function filesFromGoal(goal: string): string[] {
  const out = new Set<string>();
  // 扩展名按长度降序，否则 json 会被 js 抢先匹配成 programs/echo.js。
  const pattern =
    /(?:^|[\s（(【])((?:[\w.-]+\/)+[\w.-]+\.(?:json5|json|tsx|mjs|jsx|css|ts|js|md|py|sh))/g;
  for (const match of goal.matchAll(pattern)) {
    const rel = match[1];
    if (rel) out.add(rel);
  }
  return [...out];
}

export type ChatMsg = { role: "system" | "user" | "assistant"; content: string };

const SYSTEM_PROMPT = [
  "你是一个在代码仓库里干活的工程师。",
  "只输出一个 JSON 对象，形如 {\"summary\": \"一句话说明\", \"edits\": [{\"path\": \"相对路径\", \"content\": \"整份文件内容\"}]}。",
  "规则：",
  "1. edits 里必须是**整文件**内容，不是 diff，不要省略号，不要片段。",
  "2. path 用仓库相对路径；要新建文件就直接给新路径。",
  "3. 只改与目标相关的文件，不要顺手重排无关代码。",
  "4. 保持仓库现有的风格、命名与注释语言。",
  "5. 不确定能否编译时，宁可在 summary 里说明，也不要写半成品。",
  "6. 不要输出 JSON 之外的任何文字。",
].join("\n");

export function buildCodeMessages(input: {
  goal: string;
  files: CodeFile[];
  rules?: string;
  history?: ChatMsg[];
}): ChatMsg[] {
  const parts: string[] = [`【目标】\n${input.goal.trim()}`];
  if (input.files.length > 0) {
    parts.push(`【相关文件】\n${input.files.map((f) => `--- ${f.path} ---\n${f.content}`).join("\n\n")}`);
  } else {
    parts.push("【相关文件】\n（没有预先给出的文件；如需新建请直接给出新路径）");
  }
  if (input.rules?.trim()) {
    parts.push(`【额外约束】\n${input.rules.trim()}`);
  }
  return [
    { role: "system", content: SYSTEM_PROMPT },
    ...(input.history ?? []),
    { role: "user", content: parts.join("\n\n") },
  ];
}

/** 落盘改动，返回真正写了的相对路径。 */
export async function applyEdits(root: string, edits: CodeEdit[]): Promise<string[]> {
  const written: string[] = [];
  for (const edit of edits) {
    const abs = safeResolve(root, edit.path);
    if (!abs) continue;
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, edit.content, "utf8");
    written.push(edit.path);
  }
  return written;
}

/** 落盘前记下原内容：Map<相对路径, 原内容 | null（原本不存在）>。 */
export async function captureOriginals(
  root: string,
  paths: string[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (const rel of paths) {
    const abs = safeResolve(root, rel);
    if (!abs) continue;
    try {
      out.set(rel, await readFile(abs, "utf8"));
    } catch {
      out.set(rel, null);
    }
  }
  return out;
}

/**
 * 还原到 captureOriginals 的状态：原有文件写回，新建文件删除，
 * 顺带清掉因此产生的空目录。用在「验证没过就不留痕」。
 */
export async function restoreOriginals(
  root: string,
  originals: Map<string, string | null>,
): Promise<string[]> {
  const restored: string[] = [];
  for (const [rel, before] of originals) {
    const abs = safeResolve(root, rel);
    if (!abs) continue;
    if (before === null) {
      await rm(abs, { force: true }).catch(() => undefined);
      await pruneEmptyDirs(root, path.dirname(abs));
    } else {
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, before, "utf8");
    }
    restored.push(rel);
  }
  return restored;
}

/** 从给定目录往上删空目录，直到 root 为止。 */
async function pruneEmptyDirs(root: string, dir: string): Promise<void> {
  const rootAbs = path.resolve(root);
  let current = path.resolve(dir);
  while (current.startsWith(rootAbs + path.sep)) {
    try {
      const entries = await readdir(current);
      if (entries.length > 0) return;
    } catch {
      return;
    }
    // 只删空目录；rmdir 对非空目录会失败，正好当保护。
    await rmdir(current).catch(() => undefined);
    current = path.dirname(current);
  }
}

export type DiffLine = { kind: "add" | "del" | "same"; text: string };

/** 极简行级 diff：够看改动，不做 LCS 优化。 */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ kind: "same", text: a[i]! });
      i += 1;
      j += 1;
      continue;
    }
    const nextMatchA = a.indexOf(b[j] ?? "\u0000", i);
    const nextMatchB = b.indexOf(a[i] ?? "\u0000", j);
    if (nextMatchB >= 0 && (nextMatchA < 0 || nextMatchB - j <= nextMatchA - i)) {
      out.push({ kind: "add", text: b[j]! });
      j += 1;
    } else if (nextMatchA >= 0) {
      out.push({ kind: "del", text: a[i]! });
      i += 1;
    } else {
      if (j < b.length) {
        out.push({ kind: "add", text: b[j]! });
        j += 1;
      }
      if (i < a.length) {
        out.push({ kind: "del", text: a[i]! });
        i += 1;
      }
    }
  }
  return out;
}

export type CodePreview = {
  path: string;
  exists: boolean;
  added: number;
  removed: number;
  diff: DiffLine[];
};

export async function previewEdits(root: string, edits: CodeEdit[]): Promise<CodePreview[]> {
  const out: CodePreview[] = [];
  for (const edit of edits) {
    const abs = safeResolve(root, edit.path);
    if (!abs) continue;
    let before = "";
    let exists = false;
    try {
      before = await readFile(abs, "utf8");
      exists = true;
    } catch {
      before = "";
    }
    const diff = lineDiff(before, edit.content);
    out.push({
      path: edit.path,
      exists,
      added: diff.filter((d) => d.kind === "add").length,
      removed: diff.filter((d) => d.kind === "del").length,
      diff,
    });
  }
  return out;
}

/**
 * 按「改动前的内容」算 diff。
 * 开发循环里文件可能已经被临时写入，直接读盘会看到 +0 −0；
 * 这里用 originals 里的原内容当基线，预览才是人想看的那个差异。
 */
export function previewEditsFrom(
  originals: Map<string, string | null>,
  edits: CodeEdit[],
): CodePreview[] {
  const out: CodePreview[] = [];
  for (const edit of edits) {
    const before = originals.get(edit.path) ?? null;
    const exists = before !== null;
    const diff = lineDiff(before ?? "", edit.content);
    out.push({
      path: edit.path,
      exists,
      added: diff.filter((d) => d.kind === "add").length,
      removed: diff.filter((d) => d.kind === "del").length,
      diff,
    });
  }
  return out;
}
