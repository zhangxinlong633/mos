/**
 * Neo 工作台 API。
 *
 * 独立于驾驶台的老接口：会话持久化、斜杠命令、分段渐进、代码开发预览。
 * 会话落分布式 KVDB，换一台机器挂同一命名空间还能接着聊。
 */
import path from "node:path";
import os from "node:os";
import JSON5 from "json5";
import { deleteRecord, getRecord, putRecord, scanRecordKeys, type SystemEnv } from "../src/client.ts";
import { mosFetch } from "../src/tls-fetch.ts";
import { formatAuditLine, sortAuditEntries, type AuditEntry } from "../src/audit.ts";
import { buildNodeIdentity, isStale, localNodeId, nodeIdentityKey, type NodeIdentity } from "../src/node-identity.ts";
import {
  applyEdits,
  buildCodeMessages,
  captureOriginals,
  filesFromGoal,
  parseEdits,
  previewEdits,
  previewEditsFrom,
  restoreOriginals,
  safeResolve,
  type CodeEdit,
} from "../src/neo-workbench/coder.ts";
import {
  buildVerifyCommand,
  decideNextStep,
  extractErrorExcerpt,
  MAX_DEV_ROUNDS,
} from "../src/neo-workbench/devloop.ts";
import {
  appendMessage,
  buildSession,
  messageKey,
  safeSessionId,
  sessionKey,
  sessionPrefix,
  sortSessions,
  type ChatMessage,
  type SessionRecord,
} from "../src/neo-workbench/session.ts";
import { recordAiDecision } from "../src/ai-session.ts";
import { localNodeId } from "../src/node-identity.ts";
import { findCommand, SLASH_COMMANDS, type ParsedSlash } from "../src/neo-workbench/commands.ts";
import { modelReady, pickModelConfig, redactModel, type ModelConfig } from "../src/neo-workbench/model.ts";
import { hostArch } from "../src/place.ts";
import {
  applyEdits,
  buildCodeMessages,
  parseEdits,
  previewEdits,
  safeResolve,
  type CodeEdit,
} from "../src/neo-workbench/coder.ts";

export type WorkbenchContext = {
  root: string;
  env: SystemEnv;
  namespace: string;
  neoConfig: string;
  json: (data: unknown, status?: number) => Response;
  /** 复用驾驶台的 Neo 调用（带快照与工具）。 */
  askNeo: (
    message: string,
    session: string,
    opts?: { onTool?: (name: string) => void },
  ) => Promise<{ reply: string; session: string; tools?: string[] }>;
};

const MAX_FILE_BYTES = 200_000;
const MAX_FILES = 8;
/** 列仓库文件的上限，避免在大仓库里失控。 */
const MAX_LISTED_FILES = 20_000;
const LIST_SKIP = /(^|\/)(node_modules|\.git|\.next|var|\.neo|dist|build)\//;

/**
 * 列出仓库里的相对路径，供验证环节找配套测试。
 * 只读文件名，不读内容；跳过依赖与产物目录。
 */
async function listRepoFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  try {
    const glob = new Bun.Glob("**/*.{py,ts,tsx,mts,cts,js,jsx,mjs}");
    for await (const rel of glob.scan({ cwd: root, onlyFiles: true, dot: false })) {
      if (LIST_SKIP.test(rel)) continue;
      out.push(rel);
      if (out.length >= MAX_LISTED_FILES) break;
    }
  } catch {
    // 列不出来就退化成只看本次改动
  }
  return out;
}

function readBody<T>(req: Request): Promise<T> {
  return req.json() as Promise<T>;
}

async function loadSessionConfig(ctx: WorkbenchContext): Promise<ModelConfig> {
  let config: ModelConfig;
  try {
    const text = await Bun.file(ctx.neoConfig).text();
    config = pickModelConfig(JSON5.parse(text));
  } catch {
    config = pickModelConfig({});
  }
  // 环境变量覆盖：换供应商或临时指向本地 stub 时不用改带密钥的配置。
  const baseUrl = process.env.MOS_NEO_MODEL_BASE_URL?.trim().replace(/\/+$/, "");
  const name = process.env.MOS_NEO_MODEL_NAME?.trim();
  const apiKey = process.env.MOS_NEO_MODEL_KEY?.trim();
  return {
    baseUrl: baseUrl || config.baseUrl,
    name: name || config.name,
    apiKey: apiKey || config.apiKey,
    maxTokens: config.maxTokens,
    temperature: config.temperature,
  };
}

/** 刷新本机心跳：值班看节点身份时不该显示自己失联。 */
async function touchLocalIdentity(ctx: WorkbenchContext): Promise<void> {
  try {
    const nodeId = localNodeId(ctx.env);
    const existing = await getRecord(ctx.env, ctx.namespace, nodeIdentityKey(nodeId)).catch(() => null);
    const prev = existing ? JSON.parse(existing) as NodeIdentity : null;
    const identity = buildNodeIdentity({
      nodeId,
      os: process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "windows" : process.platform,
      arch: hostArch(),
      hostname: os.hostname(),
      capabilities: {
        wasm: ctx.env.WASM === "1",
        gui: prev?.capabilities?.gui ?? [],
      },
    });
    await putRecord(ctx.env, ctx.namespace, nodeIdentityKey(nodeId), JSON.stringify(identity));
  } catch {
    // 心跳写不进不影响查询
  }
}

async function listSessions(ctx: WorkbenchContext): Promise<SessionRecord[]> {
  const keys = await scanRecordKeys(ctx.env, ctx.namespace, "neo/session/", 200).catch(() => [] as string[]);
  const out: SessionRecord[] = [];
  for (const key of keys) {
    // 只认会话元数据键，跳过 msg/ 下的消息。
    if (key.includes("/msg/")) continue;
    const raw = await getRecord(ctx.env, ctx.namespace, key).catch(() => null);
    if (!raw) continue;
    try {
      out.push(JSON.parse(raw) as SessionRecord);
    } catch {
      // 跳过坏记录
    }
  }
  return sortSessions(out);
}

async function loadMessages(ctx: WorkbenchContext, id: string): Promise<ChatMessage[]> {
  const keys = await scanRecordKeys(ctx.env, ctx.namespace, sessionPrefix(id), 500).catch(() => [] as string[]);
  const messages: ChatMessage[] = [];
  for (const key of keys) {
    const raw = await getRecord(ctx.env, ctx.namespace, key).catch(() => null);
    if (!raw) continue;
    try {
      messages.push(JSON.parse(raw) as ChatMessage);
    } catch {
      // 跳过坏记录
    }
  }
  return messages;
}

async function saveMessage(
  ctx: WorkbenchContext,
  session: SessionRecord,
  message: ChatMessage,
  opts: { titleFrom?: boolean } = {},
): Promise<SessionRecord> {
  await putRecord(ctx.env, ctx.namespace, messageKey(session.id, session.messages), JSON.stringify(message));
  const next = appendMessage(session, message, opts);
  await putRecord(ctx.env, ctx.namespace, sessionKey(session.id), JSON.stringify(next));
  if (message.role === "assistant" && message.tools?.length) {
    await recordAiDecision(ctx.env, ctx.namespace, session.id, {
      at: message.at,
      node: localNodeId(ctx.env),
      actor: "neo",
      kind: message.tools.some((t) => t.includes("submit") || t.includes("operate")) ? "submit" : "note",
      summary: message.text.slice(0, 160),
    }).catch(() => {});
  }
  return next;
}

/** 斜杠命令在本地直接出结构化结果，不绕模型。 */
async function runSlash(ctx: WorkbenchContext, parsed: ParsedSlash): Promise<{
  ok: boolean;
  kind: string;
  title?: string;
  text: string;
  data?: unknown;
}> {
  const cmd = findCommand(parsed.name);
  if (!cmd) {
    return {
      ok: false,
      kind: "error",
      text: `没有 /${parsed.name} 这个命令。试试 /help。`,
    };
  }

  if (parsed.name === "help") {
    return {
      ok: true,
      kind: "help",
      title: "可用命令",
      text: SLASH_COMMANDS.map((c) => `${c.usage}  ${c.description}`).join("\n"),
      data: SLASH_COMMANDS,
    };
  }

  if (parsed.name === "status") {
    const res = await mosFetch(process.env, `${process.env.MOS_TLS === "1" ? "https" : "http"}://127.0.0.1:${process.env.CLIENT_PORT ?? "9780"}/api/status`);
    const data = await res.json() as Record<string, unknown>;
    const text = await describeStatus(data);
    return { ok: true, kind: "status", title: "值班", text, data };
  }

  if (parsed.name === "tasks") {
    const want = Math.max(1, Math.min(50, Number(parsed.args[0] ?? "10") || 10));
    const res = await mosFetch(process.env, `${process.env.MOS_TLS === "1" ? "https" : "http"}://127.0.0.1:${process.env.CLIENT_PORT ?? "9780"}/api/tasks`);
    const data = await res.json() as { jobs?: Record<string, unknown>[] };
    const jobs = (data.jobs ?? []).slice(0, want);
    const lines = jobs.map((j) => {
      const id = String(j.id ?? "");
      const phrase = String(j.statePhrase ?? j.status ?? "—");
      const program = String(j.program ?? "—");
      return `${id}  ${phrase}  ${program}`;
    });
    return {
      ok: true,
      kind: "tasks",
      title: `最近 ${lines.length} 条任务`,
      text: lines.join("\n") || "还没有任务。",
      data: jobs,
    };
  }

  if (parsed.name === "task") {
    const id = parsed.args[0];
    if (!id) return { ok: false, kind: "error", text: "用法：/task <任务编号>" };
    const res = await mosFetch(process.env, 
      `${process.env.MOS_TLS === "1" ? "https" : "http"}://127.0.0.1:${process.env.CLIENT_PORT ?? "9780"}/api/tasks/${encodeURIComponent(id)}`,
    );
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: string };
      return { ok: false, kind: "error", text: body.error ?? `没有任务 ${id}` };
    }
    const data = await res.json() as Record<string, unknown>;
    return {
      ok: true,
      kind: "task",
      title: id,
      text: await describeTask(data),
      data,
    };
  }

  if (parsed.name === "files") {
    const res = await mosFetch(process.env, `${process.env.MOS_TLS === "1" ? "https" : "http"}://127.0.0.1:${process.env.CLIENT_PORT ?? "9780"}/api/files`);
    const data = await res.json() as { uploads?: { key?: string; bytes?: number }[] };
    const uploads = data.uploads ?? [];
    const lines = uploads.slice(0, 20).map((u) => `${u.key ?? "—"}  ${u.bytes ?? 0} B`);
    return {
      ok: true,
      kind: "files",
      title: `最近交接 ${uploads.length} 个`,
      text: lines.join("\n") || "还没有交接文件。",
      data: uploads,
    };
  }

  if (parsed.name === "audit") {
    const want = Math.max(1, Math.min(50, Number(parsed.args[0] ?? "10") || 10));
    const keys = await scanRecordKeys(ctx.env, ctx.namespace, "audit/", 200).catch(() => [] as string[]);
    const entries: AuditEntry[] = [];
    for (const key of keys.slice(-want)) {
      const raw = await getRecord(ctx.env, ctx.namespace, key).catch(() => null);
      if (!raw) continue;
      try {
        entries.push({ ...(JSON.parse(raw) as AuditEntry), key });
      } catch {
        // 跳过坏记录
      }
    }
    const lines = sortAuditEntries(entries).map(formatAuditLine);
    return { ok: true, kind: "audit", title: "最近管理动作", text: lines.join("\n") || "还没有审计记录。", data: entries };
  }

  if (parsed.name === "nodes") {
    await touchLocalIdentity(ctx);
    const keys = await scanRecordKeys(ctx.env, ctx.namespace, "node/", 50).catch(() => [] as string[]);
    const now = Date.now();
    const lines: string[] = [];
    for (const key of keys) {
      const raw = await getRecord(ctx.env, ctx.namespace, key).catch(() => null);
      if (!raw) continue;
      try {
        const node = JSON.parse(raw) as NodeIdentity;
        const gui = node.capabilities?.gui?.length ? node.capabilities.gui.join("|") : "无";
        lines.push(
          `${node.nodeId} ${node.os}/${node.arch} · wasm ${node.capabilities?.wasm ? "开" : "关"} · gui ${gui} · ${isStale(node, now) ? "失联" : "在岗"}`,
        );
      } catch {
        // 跳过旧格式
      }
    }
    return { ok: true, kind: "nodes", title: "节点身份", text: lines.join("\n") || "还没有统一身份记录。", data: keys };
  }

  if (parsed.name === "model") {
    const config = await loadSessionConfig(ctx);
    if (parsed.args[0]) {
      return {
        ok: true,
        kind: "model",
        title: "模型",
        text: `本轮模型切换需要重启服务；当前配置仍然是 ${config.name || "未配置"}。`,
        data: redactModel(config),
      };
    }
    const safe = redactModel(config);
    const problem = modelReady(config);
    return {
      ok: true,
      kind: "model",
      title: "模型配置",
      text: problem ?? `${safe.name} @ ${safe.baseUrl} · max_tokens ${safe.maxTokens}`,
      data: safe,
    };
  }

  if (parsed.name === "submit") {
    const program = parsed.args.find((a) => !a.startsWith("--"));
    if (!program) return { ok: false, kind: "error", text: "用法：/submit programs/echo.json [--wait]" };
    const wantWait = parsed.args.includes("--wait");
    const res = await mosFetch(process.env, `${process.env.MOS_TLS === "1" ? "https" : "http"}://127.0.0.1:${process.env.CLIENT_PORT ?? "9780"}/api/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ program, wait: wantWait }),
    });
    const data = await res.json() as Record<string, unknown>;
    if (!res.ok) {
      return { ok: false, kind: "error", text: String(data.error ?? "提交失败"), data };
    }
    const submittedId = String(data.id ?? (data.job as { id?: string } | undefined)?.id ?? "");
    if (submittedId) {
      await putRecord(ctx.env, ctx.namespace, `decision/${submittedId}`, JSON.stringify({
        kind: "submit",
        program,
        wait: wantWait,
        at: Date.now(),
      })).catch(() => undefined);
    }
    const job = data.job as Record<string, unknown> | undefined;
    const id = String(data.id ?? job?.id ?? "");
    let text = id ? `已提交 ${id}` : "已提交";
    if (wantWait && id) {
      const got = await mosFetch(process.env, `${process.env.MOS_TLS === "1" ? "https" : "http"}://127.0.0.1:${process.env.CLIENT_PORT ?? "9780"}/api/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id }),
      }).then((res) => res.json()).catch(() => null) as { state?: string; verified?: boolean } | null;
      text = `任务 ${id} 状态 ${got?.state ?? "未知"}${got?.verified ? "，已核实" : ""}。只引用任务记录和核实结果，不另作判断。`;
    }
    return {
      ok: true,
      kind: "submit",
      title: wantWait ? "已提交并核对" : "已提交",
      text,
      data,
    };
  }

  if (parsed.name === "code") {
    const goal = parsed.args.join(" ").trim();
    if (!goal) return { ok: false, kind: "error", text: "用法：/code <你想让 Neo 做的改动>" };
    const result = await runCode(ctx, { goal, files: [], apply: false });
    return result;
  }

  return { ok: false, kind: "error", text: `/${parsed.name} 还没有接上。` };
}

async function describeStatus(data: Record<string, unknown>): Promise<string> {
  const lines: string[] = [];
  const planes = data.planes;
  if (Array.isArray(planes)) {
    for (const raw of planes) {
      const p = raw as Record<string, unknown>;
      lines.push(`${p.title ?? "—"}  ${p.ok ? "正常" : "异常"}`);
    }
  }
  const counts = data.counts as Record<string, number> | undefined;
  if (counts) {
    lines.push(`任务 共 ${counts.total ?? 0} · 等候 ${counts.queued ?? 0} · 运行 ${counts.running ?? 0} · 成功 ${counts.succeeded ?? 0} · 失败 ${counts.failed ?? 0}`);
  }
  return lines.join("\n") || "暂时读不到值班数据。";
}

async function describeTask(data: Record<string, unknown>): Promise<string> {
  const state = String(data.statePhrase ?? data.state ?? "—");
  const lines = [
    `${data.id ?? "—"}  ${state}`,
    `程序 ${data.program ?? "—"}${data.node ? ` · 节点 ${data.node}` : ""}`,
  ];
  if (data.verified === true) lines.push("结果已核实");
  else if (data.verified === false) lines.push("结果未核实");
  if (Array.isArray(data.verifyReasons) && data.verifyReasons.length) {
    lines.push(`核实未过：${(data.verifyReasons as string[]).join("；")}`);
  }
  const cargo = data.cargo as Record<string, unknown> | undefined;
  if (cargo?.phrase) lines.push(String(cargo.phrase));
  return lines.join("\n");
}

/** 跑一条本地验证命令，返回是否通过和输出。 */
async function runVerify(root: string, cmd: { argv: string[]; label: string }): Promise<{
  ok: boolean;
  output: string;
  label: string;
}> {
  try {
    const proc = Bun.spawn(cmd.argv, { cwd: root, stdout: "pipe", stderr: "pipe" });
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const code = await proc.exited;
    return { ok: code === 0, output: `${out}\n${err}`.trim(), label: cmd.label };
  } catch (err) {
    return {
      ok: false,
      output: `无法执行 ${cmd.argv.join(" ")}：${err instanceof Error ? err.message : String(err)}`,
      label: cmd.label,
    };
  }
}

/** 代码开发：读相关文件 → 让模型出整文件改动 → 本地验证 → 带错误再修。 */
async function runCode(ctx: WorkbenchContext, input: {
  goal: string;
  files: string[];
  apply: boolean;
}): Promise<{
  ok: boolean;
  kind: string;
  title?: string;
  text: string;
  data?: unknown;
}> {
  const config = await loadSessionConfig(ctx);
  const problem = modelReady(config);
  if (problem) {
    return { ok: false, kind: "error", text: problem };
  }
  const wanted = (input.files.length > 0 ? input.files : filesFromGoal(input.goal)).slice(0, MAX_FILES);
  const loaded: { path: string; content: string }[] = [];
  const skipped: string[] = [];
  for (const rel of wanted) {
    const abs = safeResolve(ctx.root, rel);
    if (!abs) {
      skipped.push(rel);
      continue;
    }
    // 还不存在的文件不算读入失败：模型本来就可能新建它。
    if (!(await Bun.file(abs).exists())) {
      continue;
    }
    try {
      const text = await Bun.file(abs).text();
      if (text.length > MAX_FILE_BYTES) {
        skipped.push(`${rel}（超过 ${MAX_FILE_BYTES} 字节）`);
        continue;
      }
      loaded.push({ path: rel, content: text });
    } catch {
      skipped.push(`${rel}（读不到）`);
    }
  }

  const messages = buildCodeMessages({ goal: input.goal, files: loaded });
  const rounds: { round: number; verify?: string; ok: boolean }[] = [];
  let first: string;
  try {
    first = await callModel(config, messages);
  } catch (err) {
    return { ok: false, kind: "error", text: err instanceof Error ? err.message : String(err) };
  }
  let parsed;
  try {
    parsed = parseEdits(first, ctx.root);
  } catch {
    return {
      ok: false,
      kind: "error",
      text: `模型没有给出可用的改动 JSON。原始回复：\n${first.slice(0, 800)}`,
    };
  }

  let verify: { ok: boolean | null; output: string; label: string } = {
    ok: null,
    output: "",
    label: "",
  };
  // 记下改动前的样子：既用于「验证不过就还原」，也让预览模式能验证完再撤销。
  let originals = new Map<string, string | null>();
  let decision: { kind: "done" | "fix" | "give-up"; note?: string; reason?: string } = {
    kind: "done",
    note: "验证通过",
  };

  for (let round = 1; round <= MAX_DEV_ROUNDS; round += 1) {
    const changed = parsed.edits.map((e) => e.path);
    // 先把改动落盘，再决定怎么验证：模型这一轮可能刚新建了配套测试文件，
    // 只有写完才看得到它。
    for (const rel of changed) {
      if (!originals.has(rel)) {
        const captured = await captureOriginals(ctx.root, [rel]);
        for (const [k, v] of captured) originals.set(k, v);
      }
    }
    await applyEdits(ctx.root, parsed.edits);

    const existing = await listRepoFiles(ctx.root);
    const cmd = buildVerifyCommand(changed, { existing });
    if (!cmd) {
      verify = { ok: null, output: "", label: "" };
      rounds.push({ round, ok: true });
      decision = decideNextStep({ round, verifyOk: null, error: "", changedFiles: changed });
      break;
    }
    const result = await runVerify(ctx.root, cmd);
    verify = { ok: result.ok, output: extractErrorExcerpt(result.output), label: result.label };
    rounds.push({ round, ok: result.ok, verify: result.label });
    decision = decideNextStep({
      round,
      verifyOk: result.ok,
      error: verify.output,
      changedFiles: changed,
    });
    if (decision.kind !== "fix") break;
    messages.push({ role: "assistant", content: JSON.stringify({ summary: parsed.summary, edits: parsed.edits }) });
    messages.push({ role: "user", content: decision.feedback });
    const retry = await callModel(config, messages);
    let next;
    try {
      next = parseEdits(retry, ctx.root);
    } catch {
      break;
    }
    if (next.edits.length === 0) break;
    parsed = next;
  }

  const passed = decision.kind === "done";
  const wantWrite = input.apply && parsed.edits.length > 0;
  let written: string[] = [];
  if (passed && wantWrite) {
    // 循环里已经写过；这里确保最终版本在盘上（可能是最后一轮刚改的）。
    written = await applyEdits(ctx.root, parsed.edits);
  } else if (originals.size > 0) {
    // 没通过、或只是预览：把仓库恢复成改动前的样子，不留痕。
    await restoreOriginals(ctx.root, originals);
  }

  const previews = originals.size > 0
    ? previewEditsFrom(originals, parsed.edits)
    : await previewEdits(ctx.root, parsed.edits);
  const lines = [
    parsed.summary || "（模型没有写说明）",
    ...previews.map((p) => `${p.exists ? "改" : "新建"} ${p.path}  +${p.added} −${p.removed}`),
  ];
  if (verify.label) lines.push(`验证：${verify.label} → ${verify.ok ? "通过" : "未通过"}`);
  if (verify.ok === false && verify.output) lines.push(`错误：${verify.output.split("\n")[0] ?? ""}`);
  if (parsed.rejected.length) lines.push(`已跳过：${parsed.rejected.join("、")}`);
  if (skipped.length) lines.push(`未读入：${skipped.join("、")}`);
  if (written.length) lines.push(`已写入：${written.join("、")}`);
  else if (parsed.edits.length > 0 && !passed) lines.push("验证未通过，已撤销改动，仓库保持原样。");
  else if (parsed.edits.length > 0) lines.push("验证通过。要落盘请在预览处点「写入」。");
  if (decision.kind === "give-up" && decision.reason) lines.push(`停下：${decision.reason}`);
  if (decision.kind === "done" && decision.note && decision.note !== "验证通过") lines.push(decision.note);

  return {
    ok: decision.kind !== "give-up",
    kind: written.length > 0 ? "code-applied" : "code",
    title: written.length > 0 ? "代码改动已写入" : "代码改动预览",
    text: lines.join("\n"),
    data: {
      summary: parsed.summary,
      edits: parsed.edits,
      previews,
      rejected: parsed.rejected,
      written,
      verify: { ok: verify.ok, label: verify.label, output: verify.output },
      rounds,
      decision,
    },
  };
}

/** 直接调 OpenAI 兼容的 chat/completions。 */
async function callModel(config: ModelConfig, messages: { role: string; content: string }[]): Promise<string> {
  const res = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.name,
      messages,
      max_tokens: config.maxTokens,
      temperature: config.temperature,
      stream: false,
    }),
    signal: AbortSignal.timeout(180_000),
  });
  const text = await res.text();
  if (!res.ok) {
    // 认证失败最常见：把「密钥无效」说清楚，不要把整段厂商 JSON 丢出去。
    if (res.status === 401 || res.status === 403) {
      throw new Error(`模型认证失败（HTTP ${res.status}）：检查 .neo/config.json5 的 api_key，或设 MOS_NEO_MODEL_KEY。`);
    }
    throw new Error(`模型接口 ${res.status}：${text.slice(0, 300)}`);
  }
  const body = JSON.parse(text) as { choices?: { message?: { content?: string } }[] };
  const content = body.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("模型没有返回内容");
  }
  return content;
}

/** SSE：先把阶段推给前端，再推完整回复。 */
function sseResponse(run: (emit: (event: string, data: unknown) => void) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const emit = (event: string, data: unknown) => {
        if (closed) return;
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      try {
        await run(emit);
      } catch (err) {
        emit("error", { message: err instanceof Error ? err.message : String(err) });
      } finally {
        if (!closed) {
          closed = true;
          controller.close();
        }
      }
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "access-control-allow-origin": "*",
    },
  });
}

/**
 * 工作台路由。返回 null 表示不归这里管。
 */
export async function handleWorkbench(req: Request, url: URL, ctx: WorkbenchContext): Promise<Response | null> {
  const p = url.pathname;

  if (p === "/api/neo/config" && req.method === "GET") {
    const config = await loadSessionConfig(ctx);
    await touchLocalIdentity(ctx);
    return ctx.json({ namespace: ctx.namespace, model: redactModel(config), ready: modelReady(config) === null });
  }

  if (p === "/api/neo/commands" && req.method === "GET") {
    return ctx.json({ commands: SLASH_COMMANDS });
  }

  if (p === "/api/neo/sessions" && req.method === "GET") {
    const sessions = await listSessions(ctx);
    return ctx.json({ namespace: ctx.namespace, sessions });
  }

  if (p === "/api/neo/sessions" && req.method === "POST") {
    const body = await readBody<{ id?: string; title?: string }>(req);
    const id = safeSessionId(body.id || `s${Date.now().toString(36)}`);
    const existing = await getRecord(ctx.env, ctx.namespace, sessionKey(id)).catch(() => null);
    if (existing) {
      return ctx.json({ error: `会话 ${id} 已存在` }, 409);
    }
    const session = buildSession({ id, title: body.title });
    await putRecord(ctx.env, ctx.namespace, sessionKey(id), JSON.stringify(session));
    return ctx.json({ session });
  }

  const sessionMatch = p.match(/^\/api\/neo\/sessions\/([^/]+)$/);
  if (sessionMatch) {
    const id = safeSessionId(decodeURIComponent(sessionMatch[1]!));
    if (req.method === "DELETE") {
      // 真删：先删消息，再删会话元数据。
      // 早先只把标题改成「已删除」，列表里仍然会列出来，等于删不掉。
      const keys = await scanRecordKeys(ctx.env, ctx.namespace, sessionPrefix(id), 500).catch(() => [] as string[]);
      let removed = 0;
      for (const key of keys) {
        try {
          if (await deleteRecord(ctx.env, ctx.namespace, key)) removed += 1;
        } catch {
          // 单条删失败不拦住整体
        }
      }
      const deleted = await deleteRecord(ctx.env, ctx.namespace, sessionKey(id)).catch(() => false);
      return ctx.json({ ok: true, id, messagesDeleted: removed, sessionDeleted: deleted });
    }
    if (req.method === "PATCH") {
      const body = await readBody<{ title?: string }>(req);
      const raw = await getRecord(ctx.env, ctx.namespace, sessionKey(id)).catch(() => null);
      if (!raw) return ctx.json({ error: `没有会话 ${id}` }, 404);
      const session = JSON.parse(raw) as SessionRecord;
      const next: SessionRecord = {
        ...session,
        ...(body.title?.trim() ? { title: body.title.trim() } : {}),
        updatedAt: Date.now(),
      };
      await putRecord(ctx.env, ctx.namespace, sessionKey(id), JSON.stringify(next));
      return ctx.json({ session: next });
    }
    if (req.method === "GET") {
      const raw = await getRecord(ctx.env, ctx.namespace, sessionKey(id)).catch(() => null);
      const messages = await loadMessages(ctx, id);
      const session = raw ? JSON.parse(raw) as SessionRecord : buildSession({ id });
      return ctx.json({ session, messages });
    }
  }

  const sessionChat = p.match(/^\/api\/neo\/sessions\/([^/]+)\/messages$/);
  if (sessionChat && req.method === "POST") {
    const id = safeSessionId(decodeURIComponent(sessionChat[1]!));
    const body = await readBody<{ message?: string }>(req);
    const message = (body.message ?? "").trim();
    if (!message) return ctx.json({ error: "需要 message" }, 400);
    const raw = await getRecord(ctx.env, ctx.namespace, sessionKey(id)).catch(() => null);
    let session = raw ? JSON.parse(raw) as SessionRecord : buildSession({ id });
    const reply = await ctx.askNeo(message, id);
    session = await saveMessage(ctx, session, { role: "user", text: message, at: Date.now() }, { titleFrom: true });
    session = await saveMessage(ctx, session, {
      role: "assistant",
      text: reply.reply,
      at: Date.now(),
      ...(reply.tools?.length ? { tools: reply.tools } : {}),
    });
    return ctx.json({ session, reply: reply.reply, tools: reply.tools ?? [] });
  }

  const sessionStream = p.match(/^\/api\/neo\/sessions\/([^/]+)\/stream$/);
  if (sessionStream && req.method === "POST") {
    const id = safeSessionId(decodeURIComponent(sessionStream[1]!));
    const body = await readBody<{ message?: string }>(req);
    const message = (body.message ?? "").trim();
    if (!message) return ctx.json({ error: "需要 message" }, 400);
    return sseResponse(async (emit) => {
      emit("stage", { stage: "snapshot", text: "读取驾驶台快照" });
      const raw = await getRecord(ctx.env, ctx.namespace, sessionKey(id)).catch(() => null);
      let session = raw ? JSON.parse(raw) as SessionRecord : buildSession({ id });
      session = await saveMessage(ctx, session, { role: "user", text: message, at: Date.now() }, { titleFrom: true });
      emit("stage", { stage: "thinking", text: "Neo 正在处理" });
      const reply = await ctx.askNeo(message, id, {
        onTool: (name) => emit("tool", { name }),
      });
      session = await saveMessage(ctx, session, {
        role: "assistant",
        text: reply.reply,
        at: Date.now(),
        ...(reply.tools?.length ? { tools: reply.tools } : {}),
      });
      emit("stage", { stage: "done", text: "已收到回复" });
      emit("reply", { text: reply.reply, tools: reply.tools ?? [], session });
    });
  }

  if (p === "/api/neo/slash" && req.method === "POST") {
    const body = await readBody<{ session?: string; raw?: string }>(req);
    const id = safeSessionId(body.session);
    const raw = (body.raw ?? "").trim();
    if (!raw.startsWith("/")) return ctx.json({ error: "需要一条以 / 开头的命令" }, 400);
    const name = raw.slice(1).split(/\s+/)[0] ?? "";
    const parsed: ParsedSlash = { name, args: raw.slice(1).split(/\s+/).slice(1), raw };
    const result = await runSlash(ctx, parsed);
    // 命令结果也进会话，便于回看这次值班看到了什么。
    const existing = await getRecord(ctx.env, ctx.namespace, sessionKey(id)).catch(() => null);
    let session = existing ? JSON.parse(existing) as SessionRecord : buildSession({ id });
    session = await saveMessage(ctx, session, { role: "user", text: raw, at: Date.now() }, { titleFrom: true });
    session = await saveMessage(ctx, session, {
      role: "assistant",
      text: result.text,
      at: Date.now(),
      stages: [`命令 ${raw}`],
    });
    return ctx.json({ ...result, session });
  }

  if (p === "/api/neo/code" && req.method === "POST") {
    const body = await readBody<{ goal?: string; files?: string[]; apply?: boolean }>(req);
    const goal = (body.goal ?? "").trim();
    if (!goal) return ctx.json({ error: "需要 goal" }, 400);
    const result = await runCode(ctx, {
      goal,
      files: Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : [],
      apply: body.apply === true,
    });
    return ctx.json(result, result.ok ? 200 : 502);
  }

  if (p === "/api/neo/code/apply" && req.method === "POST") {
    const body = await readBody<{ edits?: CodeEdit[] }>(req);
    const edits = Array.isArray(body.edits) ? body.edits : [];
    if (edits.length === 0) return ctx.json({ error: "需要 edits" }, 400);
    const written = await applyEdits(ctx.root, edits);
    return ctx.json({ written });
  }

  return null;
}

export { listSessions, loadMessages, runCode };
