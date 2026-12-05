// 平时只留下回答。过程信息在加上 -v 时才打印。
const showTrace = process.argv[4] === "1";
const out = await Bun.file(process.argv[2]).text();
const err = await Bun.file(process.argv[3]).text();

function body(text: string): string {
  const matched = text.match(/^结果\n([\s\S]*?)\n总结\n[\s\S]*$/);
  const kept = matched ? matched[1] : text;
  if (!kept) return "";
  return kept.endsWith("\n") ? kept : kept + "\n";
}

function plain(line: string): string {
  return line.replace(/\u001b\[[0-9;]*m/g, "");
}

function isTrace(line: string): boolean {
  const text = plain(line).trim();
  if (text.startsWith("neo tool:")) return true;
  if (text.startsWith("neo: run done ")) return true;
  if (/^\[\d+\] /.test(text)) return true;
  return false;
}

const traces: string[] = [];
const problems: string[] = [];
for (const line of err.split("\n")) {
  if (!line) continue;
  if (isTrace(line)) {
    if (showTrace) traces.push(line);
    continue;
  }
  if (plain(line).trim()) problems.push(line);
}
if (traces.length > 0) console.error(traces.join("\n"));
if (problems.length > 0) console.error(problems.join("\n"));
process.stdout.write(body(out));
