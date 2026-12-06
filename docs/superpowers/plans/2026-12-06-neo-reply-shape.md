# Neo 回复整形与气泡折叠 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Neo 对列任务/空间/键数等问题用人话短答；`mos_operate list` 与 diag 进模型前已摘要；偶发复读时气泡可折叠原始块。

**Architecture:** 在 `src/operate.ts` 的 `list` 默认输出短行表（显式 `format:"json"` 仍出完整 JSON）；`mos-diag` 文首加摘要；收紧 `admin` prompt / brief / DAG；前端 `appendNeo` 对大 JSON / 超长排查块包 `<details>`。

**Tech Stack:** Bun、`src/operate.ts`、`scripts/mos-diag.ts`、`config/config.json5`、`apps/web` cockpit（legacy-app + console.css）。

## Global Constraints

- 用语固定：分布式KVDB、分布式FS、分布式任务、Neo Agent。
- 不把 `.neo` 的 `api_key` 写入仓库或日志。
- 不为对话/快照做逐条 FS 验货。
- 网关 `listTasks` JSON API 不变；只改 Neo 走的 `operate.ts` list 默认形态。
- 未经用户明确要求不 `git commit`。

---

### Task 1: list 摘要辅助函数 + 单测

**Files:**
- Create: `src/task-list-view.ts`
- Create: `src/task-list-view.test.ts`

**Interfaces:**
- Produces:
  - `jobDisplayName(job: { program?: unknown; command?: string[] | null; shell?: string | null; label?: string | null }): string`
  - `formatTaskListSummary(listed: { jobs?: unknown[] }, opts?: { limit?: number }): string`

- [ ] **Step 1: 写失败单测**

```ts
// src/task-list-view.test.ts
import { describe, expect, test } from "bun:test";
import { formatTaskListSummary, jobDisplayName } from "./task-list-view.ts";

describe("task-list-view", () => {
  test("jobDisplayName prefers label then command", () => {
    expect(jobDisplayName({ label: "demo", command: ["echo", "ok"] })).toBe("demo");
    expect(jobDisplayName({ command: ["echo", "ok"] })).toBe("echo ok");
    expect(jobDisplayName({ program: { name: "programs/echo.json" } })).toBe("programs/echo.json");
  });

  test("formatTaskListSummary is short lines not JSON", () => {
    const text = formatTaskListSummary({
      jobs: [
        { id: "job_a", status: "succeeded", command: ["echo", "ok"] },
        { id: "job_b", status: "cancelled", command: ["echo", "ok"] },
      ],
    });
    expect(text).toContain("共 2 条");
    expect(text).toContain("job_a · succeeded · echo ok");
    expect(text).not.toContain('"idempotencyKey"');
    expect(text).not.toMatch(/^\s*\{/);
  });
});
```

- [ ] **Step 2: 跑测确认失败**

Run: `bun test src/task-list-view.test.ts`  
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现**

```ts
// src/task-list-view.ts
export function jobDisplayName(job: {
  program?: unknown;
  command?: string[] | null;
  shell?: string | null;
  label?: string | null;
}): string {
  if (typeof job.label === "string" && job.label.trim()) return job.label.trim();
  if (typeof job.program === "string" && job.program) return job.program;
  if (job.program && typeof job.program === "object" && "name" in job.program) {
    const name = (job.program as { name?: unknown }).name;
    if (typeof name === "string" && name) return name;
  }
  if (Array.isArray(job.command) && job.command.length) return job.command.join(" ");
  if (typeof job.shell === "string" && job.shell) return job.shell;
  return "—";
}

export function formatTaskListSummary(
  listed: { jobs?: unknown[] },
  opts?: { limit?: number },
): string {
  const limit = Math.max(1, Math.min(50, opts?.limit ?? 20));
  const jobs = Array.isArray(listed.jobs) ? listed.jobs : [];
  const lines = [
    `命名空间任务列表：共 ${jobs.length} 条（展示最多 ${limit}）`,
    "格式：id · 状态 · 名称",
  ];
  for (const raw of jobs.slice(0, limit)) {
    const j = (raw && typeof raw === "object" ? raw : {}) as {
      id?: string;
      status?: string;
      program?: unknown;
      command?: string[] | null;
      shell?: string | null;
      label?: string | null;
    };
    lines.push(`- ${j.id || "—"} · ${j.status || "—"} · ${jobDisplayName(j)}`);
  }
  if (jobs.length > limit) lines.push(`…另有 ${jobs.length - limit} 条未列出`);
  if (!jobs.length) lines.push("- （暂无任务）");
  return lines.join("\n");
}
```

- [ ] **Step 4: 跑测通过**

Run: `bun test src/task-list-view.test.ts`  
Expected: PASS

---

### Task 2: `operate.ts` list 默认摘要

**Files:**
- Modify: `src/operate.ts`（`op === "list"` 分支；Request 增加可选 `format?: "json" | "summary"`）

**Interfaces:**
- Consumes: `formatTaskListSummary` from `./task-list-view.ts`
- Produces: Neo 默认看到摘要；`{"op":"list","format":"json"}` 仍出完整 JSON

- [ ] **Step 1: 改 list 分支**

在 `Request` 增加 `format?: "json" | "summary"`。将：

```ts
if (op === "list") {
  console.log(JSON.stringify(await listTasks(env, namespace), null, 2));
}
```

改为：

```ts
if (op === "list") {
  const listed = await listTasks(env, namespace);
  const wantJson = req.format === "json" || process.env.MOS_OPERATE_JSON === "1";
  if (wantJson) {
    console.log(JSON.stringify(listed, null, 2));
  } else {
    const { formatTaskListSummary } = await import("./task-list-view.ts");
    console.log(formatTaskListSummary(listed as { jobs?: unknown[] }));
  }
}
```

（也可用静态 import，与文件顶部风格一致即可。）

- [ ] **Step 2: 冒烟（集群已 up 时）**

Run:

```bash
printf '%s\n' '{"op":"list"}' | bun src/operate.ts | head -15
printf '%s\n' '{"op":"list","format":"json"}' | bun src/operate.ts | head -5
```

Expected: 前者以「命名空间任务列表」开头且无 `"idempotencyKey"`；后者以 `{` 开头且含 `"jobs"`。

---

### Task 3: diag 文首摘要

**Files:**
- Modify: `scripts/mos-diag.ts`（`diagKvdb` / `diagFs` / `diagTasks`）

- [ ] **Step 1: 各段在标题后插入「摘要」2～4 行**

示例（FS，数字用已有变量）：

```ts
lines.splice(1, 0,
  line("摘要", `对象 ${cl.objects ?? "—"} · 逻辑 ${fmtBytes(cl.bytesLogical)} · 盘上 ${fmtBytes(cl.bytesOnDisk)} · 块剩余 ${freeKnown ? fmtBytes(freeSum) : "—"}`),
);
```

KVDB：`键 ${st.objects ?? "—"} · 盘上 ${fmtBytes(st.bytesOnDisk)} · 副本 ${st.effectiveReplicas ?? "—"}`  
Tasks：`工人 ${alive}/${workers.total ?? "—"} · 并发上限 ${concurrency} · 配额 ${quota || "未设限"} · 速率 ${rate || "未设限"}/min`

- [ ] **Step 2: 冒烟**

Run: `NO_COLOR=1 bun scripts/mos-diag.ts fs | head -8`  
Expected: 标题下有「摘要」行，含 GiB/对象数。

---

### Task 4: admin prompt、brief、DAG

**Files:**
- Modify: `config/config.json5`（`roles.admin.prompt`；`mos_operate` description/when；`dags` 的 `work` match）
- Modify: `config/brief.md`

- [ ] **Step 1: 在 admin prompt 末尾追加（保持原有 1–9，加 10–11）**

```
10. 回复形态：先 1～2 句结论，再最多 6 个短要点；数字用人话。禁止把完整 JSON、整段「某某排查」字段表当作正文；若工具给了「摘要」行，优先复述摘要，细节仅在用户追问时补充。
11. 列任务：只输出 id · 状态 · 名称（命令或程序名）；不要复述 idempotencyKey、env、key 路径等字段。
```

- [ ] **Step 2: brief.md 增加**

```
- 回复用人话短结论；列任务用「id · 状态 · 名称」。不要把 JSON 或整段排查字段表贴进正文。
- mos_operate list 默认已是短列表；需要完整 JSON 时才用 format:json（调试）。
```

- [ ] **Step 3: DAG `work` match 增加** `"任务名"`, `"列一下任务"`, `"有哪些任务名"`；`mos_operate` when 增加同类口语。

- [ ] **Step 4: 同步本机配置**

Run: `bun scripts/sync-neo-config.ts`  
Expected: `api_key preserved: true`，commands 仍含 `mos_operate` / `diag_*`。

---

### Task 5: 前端气泡折叠 + 欢迎语

**Files:**
- Modify: `apps/web/src/cockpit/legacy-app.ts`（`renderNeoMarkdown` 或 `appendNeo`；`resetNeoWelcome`）
- Modify: `apps/web/src/app/console/console.css`（`.neo-raw details` 样式）

**Interfaces:**
- Produces: `wrapNeoRawBlocks(text: string): string`（在 clean 之后、markdown 之前或之内）——把「看起来像整段 JSON」或「分布式X 排查」超长块包进 `<details>`

- [ ] **Step 1: 在 `cleanNeoReply` 附近增加折叠预处理**

逻辑要点：

1. 若全文 trim 后以 `{` 或 `[` 开头且长度 > 400：整段放入  
   `<details class="neo-raw"><summary>展开原始 JSON</summary><pre>…</pre></details>`，并在前方加一句「（已折叠原始输出，点开可看）」——但若走 markdown，更好在 `renderNeoMarkdown` 开头检测：命中则直接返回该 HTML（经 escape），跳过 md。
2. 若包含 `分布式` + `排查` 且总长 > 600：把从「分布式…排查」起到文末（或下一空行大段）包进  
   `<details class="neo-raw"><summary>展开排查细节</summary>…</details>`；若文首已有短句则保留在 details 外。  
   简化实现可接受：全文匹配 `/^[\s\S]*?分布式\S*排查[\s\S]{400,}$/` 时，将从第一个「分布式」排查标题起全部折叠，标题前文本保留。

```js
function foldNeoRaw(text) {
  const t = String(text || "").trim();
  if (!t) return { mode: "md", text: t };
  if ((t.startsWith("{") || t.startsWith("[")) && t.length > 400) {
    return {
      mode: "html",
      text: `<p class="md-p">（工具原始 JSON 较长，已折叠。）</p><details class="neo-raw"><summary>展开原始 JSON</summary><pre class="md-code"><code>${escapeHtml(t)}</code></pre></details>`,
    };
  }
  const m = t.match(/^(.*?)((?:分布式\S*\s*)?排查\b[\s\S]{400,})$/s);
  // 更稳：找「分布式FS 排查」等行
  const idx = t.search(/分布式(?:KVDB|FS|任务|)\s*排查/);
  if (idx >= 0 && t.length - idx > 500) {
    const head = t.slice(0, idx).trim();
    const raw = t.slice(idx).trim();
    const headHtml = head ? `<p class="md-p">${escapeHtml(head)}</p>` : `<p class="md-p">（排查细节较长，已折叠；结论见工具摘要或上方说明。）</p>`;
    return {
      mode: "html",
      text: `${headHtml}<details class="neo-raw"><summary>展开排查细节</summary><pre class="md-code"><code>${escapeHtml(raw)}</code></pre></details>`,
    };
  }
  return { mode: "md", text: t };
}
```

在 `appendNeo` 对 assistant：先 `foldNeoRaw(cleaned)`，`mode==="html"` 则 `body = folded.text`，否则 `body = renderNeoMarkdown(folded.text)`。

- [ ] **Step 2: CSS**

```css
.neo-raw {
  margin: 0.4rem 0 0;
  border: 1px solid color-mix(in oklab, var(--line, #333) 80%, transparent);
  border-radius: 8px;
  padding: 0.35rem 0.55rem;
  background: color-mix(in oklab, var(--panel, #111) 88%, transparent);
}
.neo-raw summary {
  cursor: pointer;
  font-size: 0.85em;
  opacity: 0.85;
}
.neo-raw pre {
  margin: 0.4rem 0 0;
  max-height: 240px;
  overflow: auto;
  font-size: 0.78em;
}
```

- [ ] **Step 3: 欢迎语**

改为：`我是控制台值班 Neo。可问值班、任务、空间与上限；我会先看现状再用短结论回答。细节太长时可在气泡里展开。也支持语音、朗读与附件（先交到分布式FS）。`

---

### Task 6: 端到端冒烟

**Files:** 无新增（验证用）

- [ ] **Step 1: sync + 确保 gateway 在跑**

```bash
bun scripts/sync-neo-config.ts
curl -s -m 2 -o /dev/null -w '%{http_code}\n' http://127.0.0.1:9780/
```

- [ ] **Step 2: Neo 列任务**

```bash
/usr/bin/curl -s -m 120 -X POST http://127.0.0.1:9780/api/neo/chat \
  -H 'content-type: application/json' \
  -d '{"message":"stardust现在的任务名都列一下","session":"cockpit-shape1"}' \
  -o /tmp/neo-shape-list.json -w 'http %{http_code}\n'
python3 -c "import json;d=json.load(open('/tmp/neo-shape-list.json'));print(d.get('tools'));print((d.get('reply') or '')[:500])"
```

Expected: tools 含 `mos_operate`（或等价）；reply **不含** `"idempotencyKey"`；含 job id 与状态类短行。

- [ ] **Step 3: Neo 问空间**

同法问 `s3dfs 现在多大空间`，session `cockpit-shape2`。  
Expected: tools 含 `diag_fs`；reply 为人话且含剩余/对象等数字，不是整页字段表为主（允许短列表）。

---

## Spec coverage

| Spec 项 | Task |
| --- | --- |
| list 进模型前整形 | 1–2 |
| diag 摘要头 | 3 |
| admin/brief/DAG | 4 |
| 气泡折叠 + 欢迎语 | 5 |
| 验收冒烟 | 6 |
| 不改协议 / 不验货 | Global Constraints |

## Placeholder scan

无 TBD /「适当处理」类步骤；落点钉死在 `operate.ts` list（非双改网关）。
