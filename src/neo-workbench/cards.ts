/**
 * Neo 回复里的任务编号识别。
 *
 * 值班回复常带 job 编号，前端把它渲染成卡片（统一状态、是否核实、
 * 结果与日志入口），比让人自己去任务页翻一遍快。
 */

/** 每次新建，避免共享全局正则的 lastIndex 状态。 */
function taskIdPattern(): RegExp {
  return /\b(?:job|gui)_[A-Za-z0-9][A-Za-z0-9_]*/g;
}

export function extractTaskIds(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of text.matchAll(taskIdPattern())) {
    const id = match[0];
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export type Segment =
  | { kind: "text"; text: string }
  | { kind: "card"; id: string };

/** 把一段回复切成「文字 / 任务卡片」交替的片段，供前端逐个渲染。 */
export function renderSegments(text: string): Segment[] {
  if (!text) return [];
  const segments: Segment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(taskIdPattern())) {
    const start = match.index ?? 0;
    if (start > cursor) {
      segments.push({ kind: "text", text: text.slice(cursor, start) });
    }
    segments.push({ kind: "card", id: match[0] });
    cursor = start + match[0].length;
  }
  if (cursor < text.length) {
    segments.push({ kind: "text", text: text.slice(cursor) });
  }
  return segments;
}
