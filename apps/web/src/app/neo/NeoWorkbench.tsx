"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { renderSegments, extractTaskIds } from "@mos/neo-workbench/cards";
import {
  SLASH_COMMANDS,
  parseSlash,
  slashSuggestions,
  type SlashCommand,
} from "@mos/neo-workbench/commands";
import { sortSessions, type ChatMessage, type SessionRecord } from "@mos/neo-workbench/session";
import "./workbench.css";

type ModelInfo = {
  baseUrl: string;
  name: string;
  maxTokens: number;
  temperature: number;
  configured: boolean;
};

type TaskCard = {
  id: string;
  statePhrase?: string;
  state?: string;
  verified?: boolean;
  program?: string;
  verifyReasons?: string[];
  cargo?: { phrase?: string };
};

type DiffLine = { kind: "add" | "del" | "same"; text: string };
type CodePreview = { path: string; exists: boolean; added: number; removed: number; diff: DiffLine[] };
type CodeEdit = { path: string; content: string };

type Turn = {
  key: string;
  role: "user" | "assistant" | "system";
  text: string;
  at: number;
  stages?: string[];
  tools?: string[];
  cards?: TaskCard[];
  previews?: CodePreview[];
  edits?: CodeEdit[];
  applied?: boolean;
  error?: string;
};

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    // 保留文本
  }
  if (!res.ok) {
    const message = (body && typeof body === "object" && "error" in body)
      ? String((body as { error?: unknown }).error)
      : text || res.statusText;
    throw new Error(message);
  }
  return body as T;
}

function stamp(at: number): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 从一段回复里把任务编号提到卡片区，正文里不再重复贴编号。 */
async function hydrateCards(text: string): Promise<TaskCard[]> {
  const ids = extractTaskIds(text).slice(0, 4);
  const cards: TaskCard[] = [];
  for (const id of ids) {
    try {
      const detail = await api<TaskCard & Record<string, unknown>>(`/api/tasks/${encodeURIComponent(id)}`);
      cards.push(detail);
    } catch {
      cards.push({ id, statePhrase: "读不到" });
    }
  }
  return cards;
}

export default function NeoWorkbench() {
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [active, setActive] = useState<string>("default");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [stages, setStages] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [model, setModel] = useState<ModelInfo | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [codeMode, setCodeMode] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [sideOpen, setSideOpen] = useState(false);
  const [health, setHealth] = useState<{
    ready: number;
    planeCount: number;
    lead: string;
    planes: { ok: boolean; title: string }[];
    runtime: { alive: number; queued: number; running: number; succeeded: number; failed: number };
  } | null>(null);
  const [recent, setRecent] = useState<
    { id: string; phrase: string; program: string; tone: string }[]
  >([]);
  const [storage, setStorage] = useState<{
    taskRecords: number;
    filesOk: boolean;
    lost: number;
    liveBlocks: number;
  } | null>(null);

  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === active) ?? null,
    [sessions, active],
  );

  const scrollToEnd = useCallback(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  const refreshSessions = useCallback(async () => {
    const body = await api<{ sessions: SessionRecord[] }>("/api/neo/sessions");
    const list = sortSessions(body.sessions ?? []);
    setSessions(list);
    return list;
  }, []);

  const openSession = useCallback(async (id: string) => {
    setActive(id);
    setSideOpen(false);
    localStorage.setItem("mos.neo.active", id);
    setError(null);
    setStages([]);
    try {
      const body = await api<{ session: SessionRecord; messages: ChatMessage[] }>(
        `/api/neo/sessions/${encodeURIComponent(id)}`,
      );
      const loaded: Turn[] = (body.messages ?? []).map((m, i) => ({
        key: `${id}-${i}`,
        role: m.role,
        text: m.text,
        at: m.at,
        ...(m.stages ? { stages: m.stages } : {}),
        ...(m.tools ? { tools: m.tools } : {}),
      }));
      setTurns(loaded);
      // 历史里的任务卡片按需补上，不阻塞首屏。
      void Promise.all(loaded.map(async (turn, idx) => {
        if (turn.role !== "assistant") return null;
        const cards = await hydrateCards(turn.text);
        return cards.length ? { idx, cards } : null;
      })).then((results) => {
        setTurns((prev) => {
          const next = [...prev];
          for (const item of results) {
            if (!item) continue;
            const target = next[item.idx];
            if (target) next[item.idx] = { ...target, cards: item.cards };
          }
          return next;
        });
      });
      requestAnimationFrame(scrollToEnd);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [scrollToEnd]);

  useEffect(() => {
    let cancelled = false;
    const loadHealth = async () => {
      try {
        const body = await api<{
          ready?: number;
          planeCount?: number;
          lead?: string;
          planes?: { ok: boolean; title: string }[];
          runtime?: { alive: number; queued: number; running: number; succeeded: number; failed: number };
        }>("/api/status");
        if (cancelled) return;
        setHealth({
          ready: body.ready ?? 0,
          planeCount: body.planeCount ?? 0,
          lead: body.lead ?? "",
          planes: body.planes ?? [],
          runtime: body.runtime ?? { alive: 0, queued: 0, running: 0, succeeded: 0, failed: 0 },
        });
      } catch {
        // 状态条只是锦上添花，失败就不显示
      }
    };
    // 最近任务与存储，给空状态一点真实内容
    const loadRecent = async () => {
      try {
        const [tasksBody, storageBody] = await Promise.all([
          api<{ jobs?: { id?: string; statePhrase?: string; program?: string; state?: string; verified?: boolean }[] }>("/api/tasks"),
          api<{
            record?: { taskRecords?: number };
            files?: { ok?: boolean; lost?: number; liveBlocks?: number };
          }>("/api/storage").catch(() => null),
        ]);
        if (cancelled) return;
        setRecent(
          (tasksBody.jobs ?? []).slice(0, 5).map((j) => ({
            id: String(j.id ?? ""),
            phrase: String(j.statePhrase ?? j.state ?? "—"),
            program: String(j.program ?? "—"),
            tone: j.verified === true ? "ok" : j.state === "failed" ? "bad" : "live",
          })),
        );
        if (storageBody) {
          setStorage({
            taskRecords: storageBody.record?.taskRecords ?? 0,
            filesOk: storageBody.files?.ok === true,
            lost: storageBody.files?.lost ?? 0,
            liveBlocks: storageBody.files?.liveBlocks ?? 0,
          });
        }
      } catch {
        // 列表加载失败就不显示
      }
    };
    void loadHealth();
    void loadRecent();
    const timer = setInterval(() => {
      void loadHealth();
      void loadRecent();
    }, 15_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [list, cfg] = await Promise.all([
          refreshSessions(),
          api<{ model: ModelInfo }>("/api/neo/config").catch(() => null),
        ]);
        if (cancelled) return;
        if (cfg) setModel(cfg.model);
        const stored = localStorage.getItem("mos.neo.active");
        const pick = list.find((s) => s.id === stored)?.id ?? list[0]?.id ?? "default";
        await openSession(pick);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
    // 只在首屏跑一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    scrollToEnd();
  }, [turns, stages, scrollToEnd]);

  const createSession = useCallback(async () => {
    try {
      const body = await api<{ session: SessionRecord }>("/api/neo/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      await refreshSessions();
      await openSession(body.session.id);
      inputRef.current?.focus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [openSession, refreshSessions]);

  const removeSession = useCallback(async (id: string) => {
    try {
      await api(`/api/neo/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
      const list = await refreshSessions();
      const next = list.find((s) => s.id !== id)?.id ?? "default";
      await openSession(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [openSession, refreshSessions]);

  const pushTurn = useCallback((turn: Turn) => {
    setTurns((prev) => [...prev, turn]);
  }, []);

  /** 分段渐进：先看阶段，再整段出正文。 */
  const sendChat = useCallback(async (message: string) => {
    const key = `t-${Date.now()}`;
    pushTurn({ key, role: "user", text: message, at: Date.now() });
    setBusy(true);
    setError(null);
    setStages([]);
    try {
      const res = await fetch(`/api/neo/sessions/${encodeURIComponent(active)}/stream`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message }),
      });
      if (!res.ok || !res.body) {
        const text = await res.text();
        throw new Error(text || `HTTP ${res.status}`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let final: { text: string; tools?: string[] } | null = null;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() ?? "";
        for (const chunk of chunks) {
          const eventLine = chunk.split("\n").find((l) => l.startsWith("event: "));
          const dataLine = chunk.split("\n").find((l) => l.startsWith("data: "));
          if (!eventLine || !dataLine) continue;
          const event = eventLine.slice(7).trim();
          const payload = JSON.parse(dataLine.slice(6)) as Record<string, unknown>;
          if (event === "stage") {
            const text = String(payload.text ?? "");
            setStages((prev) => [...prev, text]);
          } else if (event === "tool") {
            // 工具一执行就显示，别等最后才列出“用了什么”。
            const name = String(payload.name ?? "");
            if (name) setStages((prev) => [...prev, `调用 ${name}`]);
          } else if (event === "reply") {
            final = { text: String(payload.text ?? ""), tools: payload.tools as string[] | undefined };
          } else if (event === "error") {
            throw new Error(String(payload.message ?? "未知错误"));
          }
        }
      }
      if (!final) throw new Error("没有收到回复");
      const done = final as { text: string; tools?: string[] };
      const cards = await hydrateCards(done.text);
      pushTurn({
        key: `${key}-a`,
        role: "assistant",
        text: done.text,
        at: Date.now(),
        stages: [],
        ...(done.tools?.length ? { tools: done.tools } : {}),
        ...(cards.length ? { cards } : {}),
      });
      setStages([]);
      void refreshSessions();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      pushTurn({ key: `${key}-e`, role: "system", text: "这一轮没有成功。", at: Date.now(), error: message });
    } finally {
      setBusy(false);
      setStages([]);
    }
  }, [active, pushTurn, refreshSessions]);

  /** 斜杠命令：本地直接出结果。 */
  const runSlash = useCallback(async (raw: string) => {
    pushTurn({ key: `s-${Date.now()}`, role: "user", text: raw, at: Date.now() });
    setBusy(true);
    setError(null);
    try {
      const body = await api<{
        ok: boolean;
        text: string;
        title?: string;
        kind?: string;
        data?: unknown;
        session?: SessionRecord;
      }>("/api/neo/slash", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ session: active, raw }),
      });
      const cards = body.kind === "tasks" && Array.isArray(body.data)
        ? (body.data as TaskCard[]).slice(0, 6)
        : await hydrateCards(body.text);
      pushTurn({
        key: `s-${Date.now()}-a`,
        role: "assistant",
        text: body.title ? `${body.title}\n${body.text}` : body.text,
        at: Date.now(),
        ...(cards.length ? { cards } : {}),
      });
      if (!body.ok) setError(body.text);
      void refreshSessions();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      pushTurn({ key: `s-${Date.now()}-e`, role: "system", text: "命令没有跑通。", at: Date.now(), error: message });
    } finally {
      setBusy(false);
    }
  }, [active, pushTurn, refreshSessions]);

  /** 代码开发：先出预览，确认后再落盘。 */
  const runCode = useCallback(async (goal: string) => {
    pushTurn({ key: `c-${Date.now()}`, role: "user", text: `/code ${goal}`, at: Date.now() });
    setBusy(true);
    setError(null);
    try {
      const body = await api<{
        ok: boolean;
        text: string;
        title?: string;
        data?: { summary?: string; previews?: CodePreview[]; edits?: CodeEdit[]; rejected?: string[] };
      }>("/api/neo/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ goal }),
      });
      pushTurn({
        key: `c-${Date.now()}-a`,
        role: "assistant",
        text: body.text,
        at: Date.now(),
        ...(body.data?.previews?.length ? { previews: body.data.previews } : {}),
        ...(body.data?.edits?.length ? { edits: body.data.edits } : {}),
      });
      if (!body.ok) setError(body.text);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      pushTurn({ key: `c-${Date.now()}-e`, role: "system", text: "代码改动没有取到。", at: Date.now(), error: message });
    } finally {
      setBusy(false);
    }
  }, [pushTurn]);

  /** 确认写入：把预览里的整文件改动落到仓库。 */
  const applyTurnEdits = useCallback(async (turnKey: string, edits: CodeEdit[]) => {
    setBusy(true);
    try {
      const body = await api<{ written: string[] }>("/api/neo/code/apply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ edits }),
      });
      setTurns((prev) => prev.map((t) => (
        t.key === turnKey ? { ...t, applied: true } : t
      )));
      pushTurn({
        key: `w-${Date.now()}`,
        role: "system",
        text: `已写入：${body.written.join("、") || "（无）"}`,
        at: Date.now(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [pushTurn]);

  const submitDraft = useCallback(async () => {
    const raw = draft.trim();
    if (!raw || busy) return;
    setDraft("");
    setHistory((prev) => [...prev, raw].slice(-100));
    setHistoryIndex(-1);
    const parsed = parseSlash(raw);
    if (parsed?.name === "clear") {
      setTurns([]);
      await openSession(active);
      return;
    }
    if (parsed?.name === "code") {
      const goal = raw.replace(/^\/code\s*/, "").trim();
      if (!goal) {
        setError("用法：/code <你想让 Neo 做的改动>");
        return;
      }
      await runCode(goal);
      return;
    }
    if (parsed) {
      await runSlash(raw);
      return;
    }
    await sendChat(raw);
  }, [active, busy, draft, openSession, runCode, runSlash, sendChat]);

  // ---- 快捷键 ----
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const mod = ev.metaKey || ev.ctrlKey;
      if (mod && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        setPaletteOpen((v) => !v);
        setPaletteQuery("");
        setPaletteIndex(0);
        return;
      }
      if (ev.key === "Escape") {
        if (paletteOpen) {
          ev.preventDefault();
          setPaletteOpen(false);
          return;
        }
        const input = document.activeElement as HTMLElement | null;
        input?.blur();
      }
      if (mod && ev.key.toLowerCase() === "j") {
        ev.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [paletteOpen]);

  const paletteItems: SlashCommand[] = useMemo(() => {
    const q = paletteQuery.trim();
    if (!q) return SLASH_COMMANDS;
    return slashSuggestions(q.startsWith("/") ? q : `/${q}`);
  }, [paletteQuery]);

  useEffect(() => {
    setPaletteIndex(0);
  }, [paletteQuery]);

  const applyPalette = useCallback((cmd: SlashCommand) => {
    setPaletteOpen(false);
    const needsArg = cmd.usage.includes("<");
    setDraft(needsArg ? `/${cmd.name} ` : `/${cmd.name}`);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      const el = inputRef.current;
      if (el) el.selectionStart = el.selectionEnd = el.value.length;
    });
  }, []);

  const onComposerKeyDown = useCallback((ev: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.nativeEvent.isComposing) {
      // 命令面板开着时让 Enter 选命令。
      if (paletteOpen && paletteItems.length > 0) {
        ev.preventDefault();
        applyPalette(paletteItems[Math.min(paletteIndex, paletteItems.length - 1)]!);
        return;
      }
      ev.preventDefault();
      void submitDraft();
      return;
    }
    if (ev.key === "ArrowUp" && paletteOpen) {
      ev.preventDefault();
      setPaletteIndex((i) => Math.max(0, i - 1));
      return;
    }
    if (ev.key === "ArrowDown" && paletteOpen) {
      ev.preventDefault();
      setPaletteIndex((i) => Math.min(paletteItems.length - 1, i + 1));
      return;
    }
    // 空输入时上下键翻历史
    if ((ev.key === "ArrowUp" || ev.key === "ArrowDown") && !draft && history.length > 0) {
      ev.preventDefault();
      if (ev.key === "ArrowUp") {
        const next = historyIndex < 0 ? history.length - 1 : Math.max(0, historyIndex - 1);
        setHistoryIndex(next);
        setDraft(history[next] ?? "");
      } else {
        const next = historyIndex + 1;
        if (next >= history.length) {
          setHistoryIndex(-1);
          setDraft("");
        } else {
          setHistoryIndex(next);
          setDraft(history[next] ?? "");
        }
      }
    }
  }, [applyPalette, draft, history, historyIndex, paletteIndex, paletteItems, paletteOpen, submitDraft]);

  const onDraftChange = useCallback((value: string) => {
    setDraft(value);
    const parsed = parseSlash(value.trim());
    const wantsPalette = value.startsWith("/") && !value.includes(" ");
    setPaletteOpen(wantsPalette);
    if (wantsPalette) setPaletteQuery(value);
    setCodeMode(parsed?.name === "code");
  }, []);

  const lastTools = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const t = turns[i];
      if (t?.role === "assistant" && t.tools?.length) return t.tools;
    }
    return [] as string[];
  }, [turns]);

  const lastCards = useMemo(() => {
    const out: TaskCard[] = [];
    for (const t of turns) {
      if (t.cards) out.push(...t.cards);
    }
    const seen = new Set<string>();
    return out.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true))).slice(-6);
  }, [turns]);

  return (
    <div className="wb">
      <aside className="wb-side" data-open={sideOpen}>
        <div className="wb-brand">
          <strong>Neo 工作台</strong>
          <span>{model?.name || "未配置模型"}</span>
        </div>
        <div className="wb-sessions">
          {sessions.length === 0 && <p className="wb-ctx-empty">还没有会话。新建一个开始。</p>}
          {sessions.map((s) => (
            <button
              key={s.id}
              type="button"
              className="wb-session"
              aria-current={s.id === active}
              onClick={() => void openSession(s.id)}
            >
              <span className="wb-session-title">{s.title}</span>
              <span className="wb-session-meta">{s.messages}</span>
            </button>
          ))}
        </div>
        <div className="wb-side-foot">
          <button type="button" className="wb-btn" onClick={() => void createSession()} disabled={busy}>
            新建会话
          </button>
          <button
            type="button"
            className="wb-btn"
            data-variant="ghost"
            onClick={() => void removeSession(active)}
            disabled={busy || sessions.length === 0}
          >
            删除当前
          </button>
          <a className="wb-btn" data-variant="ghost" href="/console" style={{ textAlign: "center", textDecoration: "none" }}>
            回驾驶台
          </a>
        </div>
      </aside>

      <main className="wb-main">
        <header className="wb-head">
          <h1>{activeSession?.title ?? "Neo"}</h1>
          <div className="wb-head-actions">
            <button
              type="button"
              className="wb-btn"
              data-size="sm"
              data-variant="ghost"
              onClick={() => setSideOpen((v) => !v)}
            >
              会话
            </button>
            <button
              type="button"
              className="wb-btn"
              data-size="sm"
              data-variant="ghost"
              onClick={() => {
                setPaletteOpen(true);
                setPaletteQuery("");
              }}
            >
              命令 ⌘K
            </button>
          </div>
        </header>

        <div className="wb-log" ref={logRef}>
          {turns.length === 0 && !busy && (
            <div className="wb-welcome">
              <h2>要 Neo 做什么？</h2>
              <p>
                问值班与容量会真的去查四分部；<code>/code</code> 会改仓库里的代码，先在本地验证再等你确认。
              </p>
              {health && (
                <div className="wb-health">
                  <span className="wb-health-dot" data-ok={health.ready === health.planeCount} />
                  <strong>
                    {health.ready}/{health.planeCount} 分部在岗
                  </strong>
                  {health.planes.map((p) => (
                    <span className="wb-health-plane" key={p.title} data-ok={p.ok}>
                      {p.title}
                    </span>
                  ))}
                  <span className="wb-health-meta">
                    工人 {health.runtime.alive} · 排队 {health.runtime.queued} · 运行 {health.runtime.running}
                  </span>
                </div>
              )}
              <div className="wb-suggests">
                {[
                  { title: "看值班", desc: "四分部是否在岗、有没有异常任务", text: "现在四分部都在岗吗？有没有失败的任务？" },
                  { title: "查容量", desc: "记录键数、文件对象数与磁盘占用", text: "分布式KVDB和分布式FS各占多少空间？" },
                  { title: "列任务", desc: "最近任务的状态与账货是否可读", text: "最近有哪些任务？挑最后一条看看细节。" },
                  { title: "写点代码", desc: "新建文件并自动验证语法与测试", text: "/code 在 var/work/demo/ 下写 calc.py（add 返回和）和对应的测试。" },
                ].map((item) => (
                  <button
                    key={item.title}
                    type="button"
                    className="wb-suggest"
                    onClick={() => {
                      setDraft(item.text);
                      inputRef.current?.focus();
                    }}
                  >
                    <strong>{item.title}</strong>
                    <span>{item.desc}</span>
                  </button>
                ))}
              </div>

              {(recent.length > 0 || storage) && (
                <div className="wb-facts">
                  {storage && (
                    <div className="wb-fact-card">
                      <h3>存储</h3>
                      <div className="wb-fact-row">
                        <span>任务记录</span>
                        <strong>{storage.taskRecords}</strong>
                      </div>
                      <div className="wb-fact-row">
                        <span>文件业务</span>
                        <strong data-tone={storage.filesOk ? "ok" : "bad"}>
                          {storage.filesOk ? "就绪" : "未就绪"}
                        </strong>
                      </div>
                      <div className="wb-fact-row">
                        <span>丢失对象</span>
                        <strong data-tone={storage.lost === 0 ? "ok" : "bad"}>{storage.lost}</strong>
                      </div>
                    </div>
                  )}
                  {recent.length > 0 && (
                    <div className="wb-fact-card">
                      <h3>最近任务</h3>
                      {recent.map((item) => (
                        <div className="wb-fact-task" key={item.id}>
                          <code>{item.id}</code>
                          <span>{item.program}</span>
                          <em data-tone={item.tone}>{item.phrase}</em>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {turns.map((turn) => (
            <div className="wb-turn" key={turn.key} data-role={turn.role}>
              <div className="wb-turn-role">
                {turn.role === "user" ? "你" : turn.role === "assistant" ? "Neo" : "系统"} · {stamp(turn.at)}
              </div>
              {turn.role === "assistant" ? (
                <div className="wb-bubble">
                  {renderSegments(turn.text).map((seg, i) =>
                    seg.kind === "text" ? (
                      <span key={i}>{seg.text}</span>
                    ) : (
                      <code key={i} className="wb-task-id">
                        {seg.id}
                      </code>
                    ),
                  )}
                </div>
              ) : (
                <div className="wb-bubble">{turn.text}</div>
              )}

              {turn.stages && turn.stages.length > 0 && (
                <div className="wb-stages">
                  {turn.stages.map((s, i) => (
                    <span className="wb-stage" key={i}>
                      {s}
                    </span>
                  ))}
                </div>
              )}

              {turn.error && <div className="wb-error">{turn.error}</div>}

              {turn.cards?.map((card) => {
                const tone = card.verified === true
                  ? "ok"
                  : card.state === "failed" || card.state === "rejected"
                    ? "bad"
                    : card.state
                      ? "live"
                      : undefined;
                return (
                  <div className="wb-task-card" key={card.id}>
                    <header>
                      <span className="wb-task-id">{card.id}</span>
                      <span className="wb-pill" data-tone={tone}>
                        {card.statePhrase ?? card.state ?? "—"}
                      </span>
                    </header>
                    <div className="wb-ctx-empty">
                      {card.program ? `${card.program}` : ""}
                      {card.cargo?.phrase ? ` · ${card.cargo.phrase}` : ""}
                    </div>
                    {card.verifyReasons?.length ? (
                      <div className="wb-ctx-empty">核实未过：{card.verifyReasons.join("；")}</div>
                    ) : null}
                    <div className="wb-actions">
                      <a className="wb-btn" data-size="sm" href={`/console`} style={{ textAlign: "center", textDecoration: "none" }}>
                        看详情
                      </a>
                      <button
                        type="button"
                        className="wb-btn"
                        data-size="sm"
                        onClick={() => {
                          void api(`/api/verify`, {
                            method: "POST",
                            headers: { "content-type": "application/json" },
                            body: JSON.stringify({ id: card.id }),
                          }).then((r) => {
                            pushTurn({
                              key: `v-${Date.now()}`,
                              role: "assistant",
                              text: `已补核 ${card.id}：${JSON.stringify((r as { state?: string }).state ?? "完成")}`,
                              at: Date.now(),
                            });
                          }).catch((e) => setError(e instanceof Error ? e.message : String(e)));
                        }}
                      >
                        补核
                      </button>
                    </div>
                  </div>
                );
              })}

              {turn.previews?.map((p) => (
                <div className="wb-diff" key={p.path}>
                  <div className="wb-diff-head">
                    <span>{p.exists ? `改 ${p.path}` : `新建 ${p.path}`}</span>
                    <span>
                      +{p.added} −{p.removed}
                    </span>
                  </div>
                  {p.diff.slice(0, 200).map((line, i) => (
                    <div className="wb-diff-line" key={i} data-kind={line.kind}>
                      <span className="wb-diff-sign">
                        {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
                      </span>
                      <span>{line.text}</span>
                    </div>
                  ))}
                </div>
              ))}

              {turn.edits && turn.edits.length > 0 && (
                <div className="wb-actions">
                  <button
                    type="button"
                    className="wb-btn"
                    data-variant="primary"
                    data-size="sm"
                    disabled={busy || turn.applied === true}
                    onClick={() => void applyTurnEdits(turn.key, turn.edits ?? [])}
                  >
                    {turn.applied ? "已写入" : `写入 ${turn.edits.length} 个文件`}
                  </button>
                  <button
                    type="button"
                    className="wb-btn"
                    data-size="sm"
                    data-variant="ghost"
                    onClick={() => {
                      void navigator.clipboard?.writeText(turn.edits?.map((e) => e.content).join("\n\n") ?? "");
                    }}
                  >
                    复制内容
                  </button>
                </div>
              )}
            </div>
          ))}

          {busy && (
            <div className="wb-turn" data-role="assistant">
              <div className="wb-turn-role">Neo</div>
              <div className="wb-stages">
                {(stages.length ? stages : ["处理中"]).map((s, i) => (
                  <span className="wb-stage" key={i} data-live={i === stages.length - 1}>
                    {s}
                  </span>
                ))}
              </div>
            </div>
          )}

          {error && <div className="wb-error">{error}</div>}
        </div>

        <div className="wb-composer">
          {paletteOpen && (
            <div className="wb-palette">
              <div className="wb-palette-card">
                <input
                  autoFocus
                  value={paletteQuery}
                  onChange={(ev) => setPaletteQuery(ev.target.value)}
                  onKeyDown={(ev) => {
                    if (ev.key === "ArrowDown") {
                      ev.preventDefault();
                      setPaletteIndex((i) => Math.min(paletteItems.length - 1, i + 1));
                    } else if (ev.key === "ArrowUp") {
                      ev.preventDefault();
                      setPaletteIndex((i) => Math.max(0, i - 1));
                    } else if (ev.key === "Enter") {
                      ev.preventDefault();
                      const cmd = paletteItems[paletteIndex];
                      if (cmd) applyPalette(cmd);
                    } else if (ev.key === "Escape") {
                      ev.preventDefault();
                      setPaletteOpen(false);
                      inputRef.current?.focus();
                    }
                  }}
                  placeholder="搜命令，例如 status / task / code"
                />
                <div className="wb-palette-list">
                  {paletteItems.length === 0 && <p className="wb-ctx-empty" style={{ padding: "0.5rem" }}>没有匹配的命令。</p>}
                  {paletteItems.map((cmd, i) => (
                    <button
                      key={cmd.name}
                      type="button"
                      className="wb-palette-item"
                      data-active={i === paletteIndex}
                      onMouseEnter={() => setPaletteIndex(i)}
                      onClick={() => applyPalette(cmd)}
                    >
                      <span className="wb-palette-usage">{cmd.usage}</span>
                      <span className="wb-palette-desc">{cmd.description}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          <textarea
            ref={inputRef}
            value={draft}
            onChange={(ev) => onDraftChange(ev.target.value)}
            onKeyDown={onComposerKeyDown}
            placeholder={codeMode ? "描述要改什么，例如 给 src/place.ts 加一条 darwin/arm64 匹配" : "问值班、任务、文件；或 /code 让 Neo 改代码"}
            rows={2}
            disabled={busy}
          />
          <div className="wb-composer-bar">
            <span className="wb-hint">
              <kbd>Enter</kbd> 发送 · <kbd>Shift</kbd>+<kbd>Enter</kbd> 换行 · <kbd>⌘K</kbd> 命令
            </span>
            <button
              type="button"
              className="wb-btn"
              data-variant="primary"
              onClick={() => void submitDraft()}
              disabled={busy || !draft.trim()}
            >
              {busy ? "…" : "发送"}
            </button>
          </div>
        </div>
      </main>

      <aside className="wb-ctx">
        <section>
          <h2>模型</h2>
          <div className="wb-ctx-list">
            <div className="wb-ctx-item">
              {model ? `${model.name}${model.configured ? "" : "（缺密钥）"}` : "读取中"}
            </div>
          </div>
        </section>

        <section>
          <h2>这一轮用到的工具</h2>
          <div className="wb-ctx-list">
            {lastTools.length === 0 && <p className="wb-ctx-empty">还没有工具调用。</p>}
            {lastTools.map((t) => (
              <div className="wb-ctx-item" key={t}>
                {t}
              </div>
            ))}
          </div>
        </section>

        <section>
          <h2>本轮任务</h2>
          <div className="wb-ctx-list">
            {lastCards.length === 0 && <p className="wb-ctx-empty">还没有提到任务编号。</p>}
            {lastCards.map((c) => (
              <div className="wb-ctx-item" key={c.id}>
                {c.id} · {c.statePhrase ?? c.state ?? "—"}
              </div>
            ))}
          </div>
        </section>

        <section>
          <h2>快捷动作</h2>
          <div className="wb-actions">
            <button type="button" className="wb-btn" data-size="sm" onClick={() => void runSlash("/status")}>
              /status
            </button>
            <button type="button" className="wb-btn" data-size="sm" onClick={() => void runSlash("/tasks 8")}>
              /tasks
            </button>
            <button type="button" className="wb-btn" data-size="sm" onClick={() => void runSlash("/audit 8")}>
              /audit
            </button>
            <button type="button" className="wb-btn" data-size="sm" onClick={() => void runSlash("/nodes")}>
              /nodes
            </button>
          </div>
        </section>
      </aside>
    </div>
  );
}
