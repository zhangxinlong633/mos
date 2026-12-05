// 从 .neo/config.json5 的默认 DAG 里选一条。对得上就打印 DAG 名，不调用模型。
const configPath = process.argv[2];
const said = process.argv.slice(3).join(" ");
if (!configPath || !said.trim()) process.exit(0);

const text = await Bun.file(configPath).text();
const found: { name: string; tokens: string[] }[] = [];
const re = /name:\s*"([^"]+)"\s*,\s*match:\s*\[([^\]]*)\]/g;
for (const hit of text.matchAll(re)) {
  const tokens = [...hit[2].matchAll(/"([^"]+)"/g)].map((item) => item[1]);
  found.push({ name: hit[1], tokens });
}

const norm = said.toLowerCase().replace(/\s+/g, "");
let best = "";
let bestScore = 0;
for (const dag of found) {
  let hits = 0;
  let longest = 0;
  for (const token of dag.tokens) {
    if (!token || !norm.includes(token.toLowerCase())) continue;
    hits += 1;
    longest = Math.max(longest, token.length);
  }
  const score = hits * 100 + longest;
  if (score > bestScore) {
    bestScore = score;
    best = dag.name;
  }
}
if (best) console.log(best);
