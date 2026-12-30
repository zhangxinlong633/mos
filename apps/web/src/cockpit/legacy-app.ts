/** 驾驶台前端（浏览器模块）。挂在 Next `/console`，尚未拆 React。 */
// @ts-nocheck — 先保行为，后续按页拆组件时再补严类型。

type PageTab = "home" | "tasks" | "work" | "ops" | "neo";
type TaskFilter = "all" | "live" | "succeeded" | "failed" | "gui" | "batch" | string;

type TaskCargo = {
  phrase?: string;
  files?: number;
  filesOk?: number;
};

type TaskRuntime = {
  live?: boolean;
  attempt?: number;
  maxAttempts?: number;
  exitCode?: number | null;
  command?: string;
  lastError?: string | null;
  createdAt?: string;
  updatedAt?: string;
  timeoutSec?: number;
};

type TaskUi = {
  url?: string;
  note?: string;
  kind?: string;
  display?: string;
  rfbPort?: number;
};

type TaskRow = {
  id?: string;
  status?: string;
  program?: string;
  programPath?: string | null;
  canRerun?: boolean;
  canViewResult?: boolean;
  cargo?: TaskCargo;
  runtime?: TaskRuntime;
  ui?: TaskUi;
  source?: string;
  outputs?: { bucket?: string; log?: string; result?: string };
  inputs?: { bucket: string; key: string }[];
  files?: { bucket: string; key: string }[];
  node?: string;
};

type NeoAttachment = {
  bucket: string;
  key: string;
  bytes?: number;
  mime?: string;
  name?: string;
};

type TrendPoint = { t: number; queued: number; running: number };

type ChartLike = {
  data: unknown;
  update: (mode?: string) => void;
  destroy?: () => void;
};

type ChartStatic = {
  defaults: {
    color: string;
    borderColor: string;
    font: { family: string };
  };
  new (canvas: HTMLCanvasElement, config: unknown): ChartLike;
};

type SpeechRecognitionCtor = new () => {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

declare global {
  interface Window {
    Chart?: ChartStatic;
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  }
}


let booted = false;

export function bootCockpit(): void {
  if (booted) return;
  booted = true;
  function mustEl<T extends HTMLElement>(id: string): T {
    const el = document.getElementById(id);
    if (!el) throw new Error(`缺少元素 #${id}`);
    return el as T;
  }

  const statusEl = mustEl<HTMLElement>("status");
  const storageEl = mustEl<HTMLElement>("storage");
  const tasksEl = mustEl<HTMLElement>("tasks");
  const taskStatsEl = mustEl<HTMLElement>("task-stats");
  const taskPagerEl = mustEl<HTMLElement>("task-pager");
  const taskPageLabelEl = mustEl<HTMLElement>("task-page-label");
  const btnTaskPrev = mustEl<HTMLButtonElement>("btn-task-prev");
  const btnTaskNext = mustEl<HTMLButtonElement>("btn-task-next");
  const taskSearchEl = mustEl<HTMLInputElement>("task-search");
  const taskFiltersEl = mustEl<HTMLElement>("task-filters");
  const toastEl = mustEl<HTMLElement>("toast");
  const submitOut = mustEl<HTMLElement>("submit-out");
  const ChartLib = (globalThis as typeof globalThis & { Chart?: ChartStatic }).Chart;
  const nsEl = mustEl<HTMLElement>("ns");
  const appTitle = mustEl<HTMLElement>("app-title");
  const btnBack = mustEl<HTMLButtonElement>("btn-back");
  const viewPanel = mustEl<HTMLElement>("view-panel");
  const viewFrame = mustEl<HTMLIFrameElement>("view-frame");
  const viewNote = mustEl<HTMLElement>("view-note");
  const viewOpen = mustEl<HTMLAnchorElement>("view-open");
  const detailPanel = mustEl<HTMLElement>("detail-panel");
  const detailEl = mustEl<HTMLElement>("detail");
  const detailOut = mustEl<HTMLElement>("detail-out");
  const detailNote = mustEl<HTMLInputElement>("detail-note");
  const artifactPanel = mustEl<HTMLElement>("artifact-panel");
  const artifactTitle = mustEl<HTMLElement>("artifact-title");
  const artifactMeta = mustEl<HTMLElement>("artifact-meta");
  const artifactBody = mustEl<HTMLElement>("artifact-body");
  const btnFollowLog = mustEl<HTMLButtonElement>("btn-follow-log");
  const opsHostEl = mustEl<HTMLElement>("ops-host");
  const opsPreflightEl = mustEl<HTMLElement>("ops-preflight");
  const opsPreflightMetaEl = mustEl<HTMLElement>("ops-preflight-meta");
  const opsWorkersEl = mustEl<HTMLElement>("ops-workers");
  const opsWorkersMetaEl = mustEl<HTMLElement>("ops-workers-meta");
  const opsCapacityEl = mustEl<HTMLElement>("ops-capacity");
  const opsQuotaEl = mustEl<HTMLElement>("ops-quota");
  const opsQuotaMetaEl = mustEl<HTMLElement>("ops-quota-meta");
  const opsQuotaForm = mustEl<HTMLFormElement>("ops-quota-form");
  const opsUsersEl = mustEl<HTMLElement>("ops-users");
  const opsUsersMetaEl = mustEl<HTMLElement>("ops-users-meta");
  const opsUserForm = mustEl<HTMLFormElement>("ops-user-form");
  const opsBackupsEl = mustEl<HTMLElement>("ops-backups");
  const btnBackupNow = mustEl<HTMLButtonElement>("btn-backup-now");
  const opsAuditEl = mustEl<HTMLElement>("ops-audit");
  const opsAuditSearchEl = mustEl<HTMLInputElement>("ops-audit-search");
  const uploadsEl = mustEl<HTMLElement>("uploads");
  const uploadOut = mustEl<HTMLElement>("upload-out");
  const inputFileEl = mustEl<HTMLSelectElement>("input-file");
  const neoLog = mustEl<HTMLElement>("neo-log");
  const neoInput = mustEl<HTMLInputElement>("neo-input");
  const neoSessionEl = mustEl<HTMLElement>("neo-session");
  const neoPendingEl = mustEl<HTMLElement>("neo-pending");
  const neoFileEl = mustEl<HTMLInputElement>("neo-file");
  const neoTtsEl = mustEl<HTMLInputElement>("neo-tts");
  const btnNeo = mustEl<HTMLButtonElement>("btn-neo");
  const btnNeoAttach = mustEl<HTMLButtonElement>("btn-neo-attach");
  const btnNeoMic = mustEl<HTMLButtonElement>("btn-neo-mic");

  const pageTitles: Record<PageTab, string> = {
    home: "总览",
    tasks: "任务",
    work: "作业",
    ops: "集群运维",
    neo: "Neo",
  };

  const TASK_PAGE_SIZE = 8;

  let currentTab: PageTab = (["home", "tasks", "work", "ops", "neo"].includes(localStorage.getItem("mos.tab") || "")
    ? (localStorage.getItem("mos.tab") as PageTab)
    : "home");
  let logEventSource: EventSource | null = null;
  let artifactJobId = "";
  let cachedAuditEntries: unknown[] = [];
  let opsAuditQuery = "";
  let selectedId: string | null = null;
  let selectedLive = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let hasLiveTasks = false;
  let pollPausedUntil = 0;
  let lastTasksSig = "";
  let lastStatusSig = "";
  let allTasks: TaskRow[] = [];
  let taskPage = Math.max(1, Number(localStorage.getItem("mos.task.page") || "1") || 1);
  let taskFilter: TaskFilter = localStorage.getItem("mos.task.filter") || "all";
  let taskQuery = "";
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let neoSession = localStorage.getItem("mos.neo.session") || "cockpit";
  let homePollTimer: ReturnType<typeof setInterval> | null = null;
  let chartTasks: ChartLike | null = null;
  let chartPlanes: ChartLike | null = null;
  let chartTrend: ChartLike | null = null;
  const TREND_KEY = "mos.overview.trend";
  const TREND_MAX = 48;
  let pendingNeoAttachments: NeoAttachment[] = [];
  let neoListening = false;
  let neoRecognition: InstanceType<SpeechRecognitionCtor> | null = null;
  neoSessionEl.textContent = neoSession;
  neoTtsEl.checked = localStorage.getItem("mos.neo.tts") === "1";
  neoTtsEl.addEventListener("change", () => {
    localStorage.setItem("mos.neo.tts", neoTtsEl.checked ? "1" : "0");
    if (!neoTtsEl.checked && "speechSynthesis" in window) speechSynthesis.cancel();
  });

  function bumpInteraction() {
    pollPausedUntil = Date.now() + 5000;
  }

  function toast(message, kind = "") {
    if (!toastEl) return;
    toastEl.hidden = false;
    toastEl.className = `toast ${kind}`.trim();
    toastEl.textContent = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 2400);
  }

  function goTasks(filter = "all") {
    taskFilter = filter || "all";
    localStorage.setItem("mos.task.filter", taskFilter);
    taskPage = 1;
    localStorage.setItem("mos.task.page", "1");
    syncTaskFilters();
    renderTaskPage();
    showTab("tasks");
  }

  document.getElementById("quick-actions")?.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-go]");
    if (!btn) return;
    const go = btn.getAttribute("data-go");
    const filter = btn.getAttribute("data-filter") || "all";
    if (go === "tasks") goTasks(filter);
    else if (go === "work" || go === "neo" || go === "home") showTab(go);
  });

  document.addEventListener("pointerdown", bumpInteraction, true);
  document.addEventListener("keydown", bumpInteraction, true);

  function syncChrome() {
    const sheetOpen = !detailPanel.hidden || !viewPanel.hidden || !artifactPanel.hidden;
    btnBack.hidden = !(currentTab === "tasks" && sheetOpen);
    if (!artifactPanel.hidden) appTitle.textContent = artifactTitle.textContent || "结果";
    else if (!viewPanel.hidden) appTitle.textContent = "界面";
    else if (!detailPanel.hidden) appTitle.textContent = "任务详情";
    else appTitle.textContent = pageTitles[currentTab] || "Mos";
  }

  function stopFollowLog() {
    if (logEventSource) {
      try { logEventSource.close(); } catch { /* ignore */ }
      logEventSource = null;
    }
    btnFollowLog.classList.remove("live");
    btnFollowLog.textContent = "实时追踪";
  }

  function startFollowLog(jobId) {
    if (!jobId) return;
    if (logEventSource) {
      stopFollowLog();
      return;
    }
    btnFollowLog.classList.add("live");
    btnFollowLog.textContent = "停止追踪";
    const es = new EventSource(`/api/logs/follow?job=${encodeURIComponent(jobId)}`);
    logEventSource = es;
    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (typeof data.text === "string" && data.text.length > 0) {
          artifactBody.textContent = formatArtifactText(data.text);
          artifactBody.scrollTop = artifactBody.scrollHeight;
        }
      } catch {
        // ignore parse error
      }
    };
    es.onerror = () => {
      stopFollowLog();
    };
  }

  btnFollowLog.addEventListener("click", () => startFollowLog(artifactJobId));

  function showTab(tab: string | undefined | null) {
    const next: PageTab = (tab === "home" || tab === "tasks" || tab === "work" || tab === "ops" || tab === "neo")
      ? tab
      : "home";
    currentTab = next;
    localStorage.setItem("mos.tab", next);
    document.querySelectorAll(".page").forEach((el) => {
      el.classList.toggle("active", (el as HTMLElement).dataset.page === next);
    });
    document.querySelectorAll(".tab").forEach((el) => {
      el.classList.toggle("active", (el as HTMLElement).dataset.tab === next);
    });
    if (next !== "tasks") {
      stopFollowLog();
      detailPanel.hidden = true;
      viewPanel.hidden = true;
      artifactPanel.hidden = true;
      viewFrame.removeAttribute("src");
    }
    syncChrome();
    ensureHomePoll();
    if (next === "ops") {
      refreshOps().catch(() => {});
    }
    if (next === "neo") {
      neoInput.focus();
      neoLog.scrollTop = neoLog.scrollHeight;
    }
  }

  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => showTab(btn.dataset.tab));
  });

  btnBack.addEventListener("click", () => {
    if (!artifactPanel.hidden) {
      stopFollowLog();
      artifactPanel.hidden = true;
    } else if (!viewPanel.hidden) {
      viewPanel.hidden = true;
      viewFrame.removeAttribute("src");
    } else if (!detailPanel.hidden) {
      detailPanel.hidden = true;
      selectedId = null;
      selectedLive = false;
      ensurePoll();
    }
    syncChrome();
  });

  function formatArtifactText(text) {
    if (!text) return "";
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return text;
    }
  }

  async function openArtifact(opts) {
    stopFollowLog();
    const kind = opts.kind === "log" ? "log" : opts.kind === "file" ? "file" : "result";
    const title = kind === "log" ? "日志" : kind === "file" ? "业务文件" : "结果";
    artifactJobId = (kind === "log" && opts.job && !String(opts.job).startsWith("gui_")) ? String(opts.job) : "";
    btnFollowLog.hidden = !artifactJobId;
    showTab("tasks");
    artifactPanel.hidden = false;
    artifactTitle.textContent = title;
    artifactMeta.textContent = opts.key
      ? `${opts.bucket || "stardust"}/${opts.key}`
      : (opts.job ? `任务 ${opts.job}` : "");
    artifactBody.textContent = "加载中…";
    syncChrome();
    try {
      const q = new URLSearchParams({ kind: kind === "file" ? "result" : kind });
      if (opts.job) q.set("job", opts.job);
      if (opts.bucket) q.set("bucket", opts.bucket);
      if (opts.key) q.set("key", opts.key);
      const body = await api(`/api/artifacts?${q}`);
      if (body.bucket && body.key) {
        artifactMeta.textContent = `${body.bucket}/${body.key}`;
      }

      // 直接打开业务文件键
      if (kind === "file" || (opts.bucket && opts.bucket !== "stardust" && opts.key && !opts.job)) {
        const text = body.text || "";
        if (!text) {
          artifactBody.textContent = body.reason === "object_missing"
            ? "业务文件不存在。"
            : "业务文件存在，但内容是空的。多半上游输入 404 或拷贝写入了空串。";
          return;
        }
        artifactBody.textContent = formatArtifactText(text);
        return;
      }

      const text = body.text || "";
      if (text) {
        artifactBody.textContent = formatArtifactText(text);
        return;
      }

      const label = kind === "log" ? "日志" : "结果";
      const reasons = {
        job_gone: `队列里已没有这个任务，分布式FS上也没有这份${label}对象。多半是历史账留下的键，内容已过期或从未落盘。可重跑任务再生成。`,
        object_missing: `分布式FS里没有这份${label}（${body.bucket || "stardust"}/${body.key || "?"}）。任务记录还在，但对象已丢或未写出。`,
        empty: `${label}对象在，但内容是空的。常见原因：输入文件 404，命令仍以退出码 0 写出空结果。`,
        gui_placeholder: "这是本机 GUI 任务的占位键，没有可下载的日志/结果文件。",
        no_key: `任务记录里没有${label}键。`,
      };
      const parts = [reasons[body.reason] || `还没有${label}内容，或对象读不到。`];
      if (body.logText) {
        parts.push("", "—— 同任务日志 ——", body.logText.trim());
      }
      const files = Array.isArray(body.files) ? body.files : [];
      if (files.length) {
        parts.push("", "—— 业务输出文件 ——");
        for (const f of files) {
          const ref = `${f.bucket}/${f.key}`;
          if (f.missing) parts.push(`${ref}：不存在`);
          else if (f.empty) parts.push(`${ref}：存在但是空的`);
          else parts.push(`${ref}：`, formatArtifactText(f.text));
        }
      }
      artifactBody.textContent = parts.join("\n");
    } catch (e) {
      artifactBody.textContent = e.message;
    }
  }

  document.getElementById("btn-close-artifact").addEventListener("click", () => {
    stopFollowLog();
    artifactPanel.hidden = true;
    syncChrome();
  });

  async function api(path, opts = {}) {
    const res = await fetch(path, { credentials: "include", ...opts });
    if (res.status === 401 && path !== "/api/login") {
      window.location.replace("/login");
      throw new Error("需要重新登录");
    }
    const text = await res.text();
    let body = text;
    try {
      body = JSON.parse(text);
    } catch {
      // keep text
    }
    if (!res.ok) {
      const msg = typeof body === "object" && body && body.error ? body.error : text;
      throw new Error(msg || res.statusText);
    }
    return body;
  }

  function phrase(status) {
    if (status === "queued") return "等候中";
    if (status === "running") return "运行中";
    if (status === "succeeded") return "已完成";
    if (status === "failed") return "失败";
    if (status === "cancelled") return "已取消";
    if (status === "rejected") return "被拒绝";
    return status || "状态不明";
  }

  /** 统一状态优先：网关给的 state 比 stardust 原文可信。 */
  function mosState(j) {
    return (j && (j.state || (j.verified === true ? "succeeded" : ""))) || "";
  }

  function taskPhrase(j) {
    const state = mosState(j);
    if (!state) return phrase(j && j.status);
    if (state === "succeeded") {
      return j.verified === true ? "已完成并核实" : "已完成但未核实";
    }
    if (state === "verifying") {
      const why = Array.isArray(j.verifyReasons) && j.verifyReasons.length
        ? `（${j.verifyReasons.join("；")}）`
        : "";
      return `核对结果中${why}`;
    }
    if (state === "submitted") return "已提交";
    if (state === "scheduled") return "等候中";
    if (state === "running") return "运行中";
    if (state === "failed") return "失败";
    if (state === "cancelled") return "已取消";
    if (state === "rejected") return "被拒绝";
    return "状态不明";
  }

  function statusClass(status) {
    if (status === "queued" || status === "running") return "live";
    if (status === "succeeded") return "ok";
    if (status === "failed" || status === "rejected") return "bad";
    return "dim";
  }

  /** 未核实的结果不能染成成功色。 */
  function taskClass(j) {
    const state = mosState(j);
    if (!state) return statusClass(j && j.status);
    if (state === "succeeded") return j.verified === true ? "ok" : "live";
    if (state === "verifying" || state === "submitted") return "live";
    if (state === "scheduled" || state === "running") return "live";
    if (state === "failed" || state === "rejected") return "bad";
    return "dim";
  }

  function escapeAttr(value) {
    return String(value ?? "").replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
  }

  function stripAnsi(value) {
    return String(value ?? "").replace(/\u001b\[[0-9;]*m/g, "");
  }

  /** 去掉 neo/模型偶发带上的角色前缀，避免气泡里出现 [admin][admin]。 */
  function cleanNeoReply(raw) {
    let text = stripAnsi(raw).replace(/\r\n/g, "\n").trim();
    text = text.replace(/^(?:\s*\[(?:admin|system|assistant|user)\]\s*)+/i, "");
    text = text.replace(/^(?:\s*(?:admin|assistant)\s*[:：]\s*)+/i, "");
    text = text.replace(/(?:\[admin\]\s*)+/gi, "");
    return text.trim();
  }

  /** 超长原始 JSON 或排查字段表折进气泡，短结论留在外面。 */
  function foldNeoRaw(text) {
    const t = String(text || "").trim();
    if (!t) return { mode: "md", text: t };
    if ((t.startsWith("{") || t.startsWith("[")) && t.length > 400) {
      return {
        mode: "html",
        text: `<p class="md-p">（工具原始 JSON 较长，已折叠。）</p><details class="neo-raw"><summary>展开原始 JSON</summary><pre class="md-code"><code>${escapeHtml(t)}</code></pre></details>`,
      };
    }
    const idx = t.search(/分布式(?:KVDB|FS|任务|)\s*排查/);
    if (idx >= 0 && t.length - idx > 500) {
      const head = t.slice(0, idx).trim();
      const raw = t.slice(idx).trim();
      const headHtml = head
        ? `<p class="md-p">${escapeHtml(head)}</p>`
        : `<p class="md-p">（排查细节较长，已折叠；结论见工具摘要或上方说明。）</p>`;
      return {
        mode: "html",
        text: `${headHtml}<details class="neo-raw"><summary>展开排查细节</summary><pre class="md-code"><code>${escapeHtml(raw)}</code></pre></details>`,
      };
    }
    return { mode: "md", text: t };
  }

  /** 元信息只给人看：Neo + 实际用过的工具，不展示裸 role 名。 */
  function formatNeoMeta(role, tools = []) {
    const toolNames = [...new Set((tools || [])
      .map((t) => String(t || "").trim())
      .filter((t) => t && !/^(admin|assistant|system|user)$/i.test(t)))];
    if (toolNames.length) return `Neo · ${toolNames.join(" · ")}`;
    if (role && !/^(admin|assistant)$/i.test(role)) return `Neo · ${role}`;
    return "Neo";
  }

  /** Neo 回复：安全子集 Markdown + 状态着色。 */
  function renderNeoMarkdown(raw) {
    const text = cleanNeoReply(raw).replace(/\r\n/g, "\n");
    const blocks = [];
    const withSlots = text.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
      const cls = lang ? ` class="lang-${escapeAttr(lang)}"` : "";
      const html = `<pre class="md-code"><code${cls}>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`;
      const slot = `@@MDCODE${blocks.length}@@`;
      blocks.push(html);
      return `\n${slot}\n`;
    });
    const lines = withSlots.split("\n");
    const out = [];
    let listBuf = [];
    const flushList = () => {
      if (!listBuf.length) return;
      out.push(`<ul class="md-list">${listBuf.map((item) => `<li>${item}</li>`).join("")}</ul>`);
      listBuf = [];
    };
    const inline = (line) => {
      let s = escapeHtml(line);
      s = s.replace(/`([^`]+)`/g, '<code class="md-inline">$1</code>');
      s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      s = s.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "<em>$1</em>");
      s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a class="md-link" href="$2" target="_blank" rel="noopener">$1</a>');
      s = s.replace(/(https?:\/\/[^\s<]+)/g, '<a class="md-link" href="$1" target="_blank" rel="noopener">$1</a>');
      s = s.replace(/(正常|在岗|账货可读|可承接)/g, '<span class="md-ok">$1</span>');
      s = s.replace(/(未就绪|失败|不完整|错误|取消)/g, '<span class="md-bad">$1</span>');
      s = s.replace(/(等候中|运行中|警告)/g, '<span class="md-warn">$1</span>');
      s = s.replace(/(分布式KVDB|分布式FS|分布式任务|Neo Agent)/g, '<span class="md-term">$1</span>');
      return s;
    };
    for (const line of lines) {
      const slot = line.match(/^@@MDCODE(\d+)@@$/);
      if (slot) {
        flushList();
        out.push(blocks[Number(slot[1])] || "");
        continue;
      }
      const heading = line.match(/^(#{1,3})\s+(.+)$/);
      if (heading) {
        flushList();
        const level = heading[1].length;
        out.push(`<h${level + 2} class="md-h">${inline(heading[2])}</h${level + 2}>`);
        continue;
      }
      const li = line.match(/^\s*[-*•]\s+(.+)$/) || line.match(/^\s*\d+\.\s+(.+)$/);
      if (li) {
        listBuf.push(inline(li[1]));
        continue;
      }
      flushList();
      if (!line.trim()) {
        out.push('<div class="md-gap"></div>');
        continue;
      }
      out.push(`<p class="md-p">${inline(line)}</p>`);
    }
    flushList();
    return `<div class="md">${out.join("")}</div>`;
  }

  function fmtTime(value) {
    if (!value) return "—";
    try {
      return new Date(value).toLocaleString();
    } catch {
      return value;
    }
  }

  function fmtDurationMs(value) {
    const ms = Math.max(0, Number(value) || 0);
    if (ms < 1000) return `${Math.round(ms)}ms`;
    if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
    const totalSec = Math.floor(ms / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return h > 0 ? `${h}时 ${m}分` : `${m}分 ${s}秒`;
  }

  function showUi(ui) {
    showTab("tasks");
    if (!ui?.url) {
      if (ui?.note) {
        viewPanel.hidden = false;
        viewFrame.removeAttribute("src");
        viewNote.textContent = ui.note;
        viewOpen.hidden = true;
        syncChrome();
      }
      return;
    }
    viewPanel.hidden = false;
    viewOpen.hidden = false;
    viewOpen.href = ui.url;
    viewNote.textContent = ui.note || `界面 ${ui.kind || ""}`;
    viewFrame.src = ui.url;
    syncChrome();
  }

  function renderStorage(storage) {
    if (!storage) {
      storageEl.innerHTML = `<p class="muted">暂无存储信息</p>`;
      return;
    }
    const rows = [storage.record, storage.files].filter(Boolean);
    storageEl.innerHTML = `<div class="storage-rows">${rows.map((row) => `
      <div class="storage-row">
        <div class="title"><span>${row.title}</span><span class="${row.ok ? "ok" : "bad"}">${row.ok ? "正常" : "未就绪"}</span></div>
        <div class="note">${row.note || ""}</div>
      </div>
    `).join("")}</div>`;
  }

  function ensurePoll() {
    const need = hasLiveTasks || (selectedLive && selectedId && !detailPanel.hidden);
    if (need && !pollTimer) {
      pollTimer = setInterval(() => {
        if (Date.now() < pollPausedUntil) return;
        refreshTasks({ quiet: true }).catch(() => {});
        refreshStatus({ quiet: true }).catch(() => {});
        if (selectedLive && selectedId && !detailPanel.hidden) {
          // 编辑说明时不要抢焦点
          if (document.activeElement === detailNote) return;
          openDetail(selectedId, { quiet: true }).catch(() => {});
        }
      }, 2500);
    }
    if (!need && pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function ensureHomePoll() {
    const onHome = currentTab === "home";
    if (onHome && !homePollTimer) {
      homePollTimer = setInterval(() => {
        if (Date.now() < pollPausedUntil) return;
        if (currentTab !== "home") return;
        refreshStatus({ quiet: false }).catch(() => {});
      }, 8000);
    }
    if (!onHome && homePollTimer) {
      clearInterval(homePollTimer);
      homePollTimer = null;
    }
  }

  function fmtUptime(sec) {
    const n = Math.max(0, Number(sec) || 0);
    const d = Math.floor(n / 86400);
    const h = Math.floor((n % 86400) / 3600);
    const m = Math.floor((n % 3600) / 60);
    const s = n % 60;
    if (d > 0) return `${d}天 ${h}时`;
    if (h > 0) return `${h}时 ${m}分`;
    if (m > 0) return `${m}分 ${s}秒`;
    return `${s}秒`;
  }

  function loadTrend() {
    try {
      const raw = JSON.parse(localStorage.getItem(TREND_KEY) || "[]");
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  function pushTrend(sample) {
    const list = loadTrend();
    const last = list[list.length - 1];
    if (last && Date.now() - last.t < 4000) {
      list[list.length - 1] = sample;
    } else {
      list.push(sample);
    }
    while (list.length > TREND_MAX) list.shift();
    localStorage.setItem(TREND_KEY, JSON.stringify(list));
    return list;
  }

  function chartDefaults() {
    if (!ChartLib) return;
    ChartLib.defaults.color = "#8b9aab";
    ChartLib.defaults.borderColor = "rgba(36,49,64,0.9)";
    ChartLib.defaults.font.family = getComputedStyle(document.body).fontFamily;
  }

  function upsertDoughnut(existing, canvas, labels, values, colors) {
    if (!ChartLib || !canvas) return existing;
    const data = {
      labels,
      datasets: [{
        data: values,
        backgroundColor: colors,
        borderWidth: 0,
        hoverOffset: 4,
      }],
    };
    if (existing) {
      existing.data = data;
      existing.update("none");
      return existing;
    }
    return new ChartLib(canvas, {
      type: "doughnut",
      data,
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "68%",
        plugins: {
          legend: {
            position: "bottom",
            labels: { boxWidth: 10, boxHeight: 10, padding: 12, font: { size: 11 } },
          },
        },
      },
    });
  }

  function upsertTrend(existing, canvas, points) {
    if (!ChartLib || !canvas) return existing;
    const labels = points.map((p) => {
      const d = new Date(p.t);
      return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
    });
    const data = {
      labels,
      datasets: [
        {
          label: "排队",
          data: points.map((p) => p.queued ?? 0),
          borderColor: "#e6c07b",
          backgroundColor: "rgba(230,192,123,0.18)",
          tension: 0.35,
          fill: true,
          pointRadius: 0,
          borderWidth: 2,
        },
        {
          label: "运行中",
          data: points.map((p) => p.running ?? 0),
          borderColor: "#4aa3f5",
          backgroundColor: "rgba(74,163,245,0.14)",
          tension: 0.35,
          fill: true,
          pointRadius: 0,
          borderWidth: 2,
        },
      ],
    };
    if (existing) {
      existing.data = data;
      existing.update("none");
      return existing;
    }
    return new ChartLib(canvas, {
      type: "line",
      data,
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: {
            position: "bottom",
            labels: { boxWidth: 10, boxHeight: 10, padding: 12, font: { size: 11 } },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { maxTicksLimit: 5, font: { size: 10 } },
          },
          y: {
            beginAtZero: true,
            ticks: { precision: 0, font: { size: 10 } },
            grid: { color: "rgba(36,49,64,0.65)" },
          },
        },
      },
    });
  }

  function renderOverviewCharts(s) {
    chartDefaults();
    const tasks = s.tasks || {};
    const taskLabels = ["等候", "运行", "完成", "失败", "其它"];
    const taskValues = [
      tasks.queued || 0,
      tasks.running || 0,
      tasks.succeeded || 0,
      (tasks.failed || 0) + (tasks.rejected || 0),
      (tasks.cancelled || 0) + (tasks.other || 0),
    ];
    const taskColors = ["#e6c07b", "#4aa3f5", "#3ecf8e", "#f07178", "#6b7c8f"];
    if (taskValues.every((n) => n === 0)) {
      taskValues[4] = 1;
      taskLabels[4] = "暂无";
    }
    chartTasks = upsertDoughnut(
      chartTasks,
      document.getElementById("chart-tasks"),
      taskLabels,
      taskValues,
      taskColors,
    );

    const planes = s.planes || [];
    const ok = planes.filter((p) => p.ok).length;
    const bad = Math.max(0, planes.length - ok);
    chartPlanes = upsertDoughnut(
      chartPlanes,
      document.getElementById("chart-planes"),
      ["正常", "未就绪"],
      [ok || (bad ? 0 : 1), bad],
      ["#3ecf8e", "#f07178"],
    );

    const rt = s.runtime || {};
    const points = pushTrend({
      t: Date.now(),
      queued: Number(rt.queued ?? tasks.queued ?? 0),
      running: Number(rt.running ?? tasks.running ?? 0),
    });
    chartTrend = upsertTrend(chartTrend, document.getElementById("chart-trend"), points);
  }

  function tasksSignature(jobs) {
    return JSON.stringify((jobs || []).map((j) => ([
      j.id,
      j.status,
      j.program,
      j.canRerun,
      j.cargo?.phrase,
      j.runtime?.attempt,
      j.runtime?.exitCode,
      j.runtime?.command,
      j.ui?.url,
      j.ui?.kind,
    ])));
  }

  function taskStats(jobs) {
    const stats = {
      total: jobs.length,
      running: 0,
      queued: 0,
      succeeded: 0,
      failed: 0,
      other: 0,
      gui: 0,
      batch: 0,
    };
    for (const j of jobs) {
      if (String(j.id || "").startsWith("gui_") || j.ui?.kind) stats.gui += 1;
      else stats.batch += 1;
      const state = mosState(j) || j.status;
      if (state === "running") stats.running += 1;
      else if (state === "queued" || state === "scheduled" || state === "submitted") stats.queued += 1;
      else if (state === "succeeded") stats.succeeded += 1;
      else if (state === "failed" || state === "rejected") stats.failed += 1;
      else if (state === "verifying") stats.other += 1;
      else stats.other += 1;
    }
    return stats;
  }

  function matchesTaskFilter(j) {
    const id = String(j.id || "");
    const isGui = id.startsWith("gui_") || Boolean(j.ui?.kind);
    const state = mosState(j) || j.status;
    if (taskFilter === "live") {
      return state === "running" || state === "queued" || state === "scheduled"
        || state === "submitted" || state === "verifying";
    }
    if (taskFilter === "succeeded") return state === "succeeded" && j.verified === true;
    if (taskFilter === "failed") return state === "failed" || state === "rejected";
    if (taskFilter === "gui") return isGui;
    if (taskFilter === "batch") return !isGui;
    return true;
  }

  function filteredTasks() {
    const q = taskQuery.trim().toLowerCase();
    return allTasks.filter((j) => {
      if (!matchesTaskFilter(j)) return false;
      if (!q) return true;
      const hay = `${j.id || ""} ${j.program || ""} ${j.status || ""} ${mosState(j)}`.toLowerCase();
      return hay.includes(q);
    });
  }

  function taskPageCount() {
    return Math.max(1, Math.ceil((filteredTasks().length || 0) / TASK_PAGE_SIZE));
  }

  function clampTaskPage() {
    const pages = taskPageCount();
    if (taskPage > pages) taskPage = pages;
    if (taskPage < 1) taskPage = 1;
    localStorage.setItem("mos.task.page", String(taskPage));
  }

  function syncTaskFilters() {
    taskFiltersEl?.querySelectorAll(".chip").forEach((el) => {
      el.classList.toggle("active", el.getAttribute("data-filter") === taskFilter);
    });
  }

  function renderTaskStats() {
    const s = taskStats(allTasks);
    const live = s.running + s.queued;
    const filtered = filteredTasks().length;
    taskStatsEl.innerHTML = `
      <button type="button" class="task-stat" data-filter="all"><span class="n">${s.total}</span><span class="l">全部</span></button>
      <button type="button" class="task-stat" data-filter="live"><span class="n live">${live}</span><span class="l">进行中</span></button>
      <button type="button" class="task-stat" data-filter="succeeded"><span class="n ok">${s.succeeded}</span><span class="l">已完成</span></button>
      <button type="button" class="task-stat" data-filter="failed"><span class="n bad">${s.failed}</span><span class="l">失败</span></button>
    `;
    if (taskFilter !== "all" || taskQuery) {
      taskStatsEl.insertAdjacentHTML(
        "beforeend",
        `<div class="task-stat filter-note"><span class="n dim">${filtered}</span><span class="l">当前筛选</span></div>`,
      );
    }
  }

  function renderTaskPager() {
    const pages = taskPageCount();
    const total = filteredTasks().length;
    const show = total > TASK_PAGE_SIZE;
    taskPagerEl.hidden = !show;
    taskPageLabelEl.textContent = `${taskPage} / ${pages}`;
    btnTaskPrev.disabled = taskPage <= 1;
    btnTaskNext.disabled = taskPage >= pages;
  }

  function renderTaskPage() {
    clampTaskPage();
    renderTaskStats();
    renderTaskPager();
    syncTaskFilters();
    const list = filteredTasks();
    if (!allTasks.length) {
      tasksEl.innerHTML = `<li class="empty-state">还没有任务。<button type="button" class="linkish" data-go-work>去作业提交</button></li>`;
      return;
    }
    if (!list.length) {
      tasksEl.innerHTML = `<li class="empty-state">没有符合筛选的任务。<button type="button" class="linkish" data-clear-filter>清除筛选</button></li>`;
      return;
    }
    const start = (taskPage - 1) * TASK_PAGE_SIZE;
    const jobs = list.slice(start, start + TASK_PAGE_SIZE);
    tasksEl.innerHTML = jobs.map((j) => {
      const ui = j.ui;
      const uiBit = ui?.url
        ? `<a href="${ui.url}" data-ui-url="${escapeAttr(ui.url)}" data-ui-note="${escapeAttr(ui.note)}" data-ui-kind="${escapeAttr(ui.kind)}">打开界面</a>`
        : ui?.kind
          ? `<span class="note">界面 ${escapeHtml(ui.kind)}</span>`
          : "";
      const cargo = j.cargo;
      const cargoClass = cargo?.phrase === "账货可读" ? "ok" : "warn";
      const cargoHtml = cargo
        ? `<span class="cargo ${cargoClass}">${escapeHtml(cargo.phrase)}</span>`
        : "";
      const rt = j.runtime || {};
      const name = j.program || j.id || "?";
      const kind = String(j.id || "").startsWith("gui_") || ui?.kind ? "GUI" : "批";
      const attempt = rt.attempt != null
        ? `第 ${rt.attempt}/${rt.maxAttempts ?? "?"} 次`
        : "";
      const exit = rt.exitCode != null ? `退出码 ${rt.exitCode}` : "";
      const runtimeBits = [attempt, exit].filter(Boolean)
        .map((b) => `<span>${escapeHtml(b)}</span>`).join("");
      const sub = [runtimeBits, uiBit].filter(Boolean).join("");
      return `<li data-id="${escapeAttr(j.id)}" class="task-row">
        <button type="button" class="row-hit" data-act="view" aria-label="查看 ${escapeAttr(name)}">
          <div class="row-main">
            <div class="name">
              <strong>${escapeHtml(name)}</strong>
              <span class="kind-tag">${kind}</span>
            </div>
            <span class="status-pill ${taskClass(j)}">${taskPhrase(j)}</span>
            ${cargoHtml}
          </div>
          <div class="id">${escapeHtml(j.id || "")}</div>
          ${sub ? `<div class="row-sub">${sub}</div>` : ""}
        </button>
        <div class="task-actions">
          <button type="button" data-act="result" ${j.canViewResult ? "" : "disabled"}>结果</button>
          <button type="button" data-act="rerun" ${j.canRerun ? "" : "disabled"}>重跑</button>
          <button type="button" data-act="delete" class="danger">删除</button>
        </div>
      </li>`;
    }).join("");
  }

  taskStatsEl.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-filter]");
    if (!btn) return;
    goTasks(btn.getAttribute("data-filter") || "all");
  });

  taskFiltersEl?.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-filter]");
    if (!btn) return;
    taskFilter = btn.getAttribute("data-filter") || "all";
    localStorage.setItem("mos.task.filter", taskFilter);
    taskPage = 1;
    localStorage.setItem("mos.task.page", "1");
    renderTaskPage();
  });

  taskSearchEl?.addEventListener("input", () => {
    taskQuery = taskSearchEl.value || "";
    taskPage = 1;
    renderTaskPage();
  });

  btnTaskPrev.addEventListener("click", () => {
    if (taskPage <= 1) return;
    taskPage -= 1;
    localStorage.setItem("mos.task.page", String(taskPage));
    renderTaskPage();
  });

  btnTaskNext.addEventListener("click", () => {
    if (taskPage >= taskPageCount()) return;
    taskPage += 1;
    localStorage.setItem("mos.task.page", String(taskPage));
    renderTaskPage();
  });

  syncTaskFilters();

  async function refreshStatus(opts = {}) {
    const s = await api("/api/status");
    const sig = JSON.stringify({
      ns: s.namespace,
      lead: s.lead,
      planes: s.planes,
      runtime: s.runtime,
      tasks: s.tasks,
      uploads: s.uploads,
      uptimeSec: s.uptimeSec,
      load: s.load,
      storage: s.storage,
    });
    if (opts.quiet && sig === lastStatusSig) {
      if (currentTab === "home") renderOverviewCharts(s);
      return;
    }
    lastStatusSig = sig;
    nsEl.textContent = s.namespace || "mos";
    const planes = s.planes || [];
    const ready = s.ready ?? planes.filter((p) => p.ok).length;
    const planeCount = s.planeCount ?? (planes.length || 4);
    const rt = s.runtime || {};
    const uploads = s.uploads || {};
    const load = s.load;
    statusEl.classList.remove("muted");
    statusEl.innerHTML = `
      <article class="card hero-card">
        <div class="hero-top">
          <p class="hero-lead">${escapeHtml(s.lead || "")}</p>
          <div class="ready-badge">
            <span class="n">${ready}/${planeCount}</span>
            <span class="l">就绪</span>
          </div>
        </div>
        <div class="hero-meta">
          <span class="meta-chip">Uptime <strong>${escapeHtml(fmtUptime(s.uptimeSec))}</strong></span>
          <span class="meta-chip">主机 <strong>${escapeHtml(s.host || "—")}</strong></span>
          ${load ? `<span class="meta-chip">Load <strong>${Number(load["1m"]).toFixed(2)}</strong></span>` : ""}
          <span class="meta-chip">NS <strong>${escapeHtml(s.namespace || "mos")}</strong></span>
        </div>
        <div class="planes-mini">${planes.map((p) => `
          <div class="plane-mini">
            <span class="t">${escapeHtml(p.title)}</span>
            <span class="${p.ok ? "ok" : "bad"}">${p.ok ? "正常" : "未就绪"}</span>
            <span class="ms">${p.ms != null ? `${p.ms}ms` : ""}</span>
          </div>
        `).join("")}</div>
      </article>
      <div class="kpi-grid">
        <button type="button" class="kpi" data-go="tasks" data-filter="batch"><span class="n live">${rt.alive ?? "—"}</span><span class="l">工人</span></button>
        <button type="button" class="kpi" data-go="tasks" data-filter="live"><span class="n warn">${rt.queued ?? s.tasks?.queued ?? "—"}</span><span class="l">排队</span></button>
        <button type="button" class="kpi" data-go="tasks" data-filter="live"><span class="n live">${rt.running ?? s.tasks?.running ?? "—"}</span><span class="l">运行中</span></button>
        <button type="button" class="kpi" data-go="work"><span class="n ok">${uploads.recent ?? 0}</span><span class="l">近期上传</span></button>
      </div>
    `;
    renderOverviewCharts(s);
    renderStorage(s.storage);
  }

  statusEl.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-go]");
    if (!btn) return;
    const go = btn.getAttribute("data-go");
    const filter = btn.getAttribute("data-filter") || "all";
    if (go === "tasks") goTasks(filter);
    else if (go) showTab(go);
  });

  async function refreshTasks(opts = {}) {
    const data = await api("/api/tasks");
    const jobs = data.jobs || [];
    hasLiveTasks = jobs.some((j) => j.runtime?.live || j.status === "queued" || j.status === "running");
    ensurePoll();
    const sig = tasksSignature(jobs);
    if (opts.quiet && sig === lastTasksSig) return;
    lastTasksSig = sig;
    allTasks = jobs;
    renderTaskPage();
  }

  function guiCreatedAt(id) {
    if (!id?.startsWith("gui_")) return null;
    const n = Number.parseInt(id.slice(4), 36);
    return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : null;
  }

  function detailRow(label, valueHtml, { empty = false } = {}) {
    if (empty) return "";
    return `<div><span class="k">${escapeHtml(label)}</span><span>${valueHtml}</span></div>`;
  }

  function detailTextRow(label, value) {
    if (value == null || value === "" || value === "—") return "";
    return detailRow(label, escapeHtml(String(value)));
  }

  async function openDetail(id, opts = {}) {
    selectedId = id;
    showTab("tasks");
    detailPanel.hidden = false;
    syncChrome();
    if (!opts.quiet) {
      detailEl.textContent = "加载中…";
      detailOut.hidden = true;
    }
    const d = await api(`/api/tasks/${encodeURIComponent(id)}`);
    detailNote.value = d.ui?.note || d.record?.ui?.note || "";
    const rt = d.runtime || {};
    const ui = d.ui || d.record?.ui || {};
    const stages = d.stages || d.record?.stages || {};
    const stageText = [
      ["submitMs", "提交"],
      ["queueMs", "排队"],
      ["claimMs", "领取"],
      ["runMs", "执行"],
      ["uploadMs", "上传结果"],
      ["verifyMs", "核实"],
    ]
      .filter(([key]) => stages[key] != null)
      .map(([key, label]) => `${label} ${fmtDurationMs(stages[key])}`)
      .join(" · ");
    const isGui = id.startsWith("gui_") || Boolean(ui.kind);
    const created = rt.createdAt || guiCreatedAt(id);
    const liveNote = rt.live
      ? `<p class="poll-note">运行中，约每 2 秒刷新状态与日志。</p>`
      : "";
    const modeNote = isGui
      ? `<p class="poll-note">本机 GUI 任务：不经 stardust 队列，因此没有命令尝试/退出码等批任务字段。</p>`
      : "";
    const resultRef = d.artifacts?.result || (d.outputs?.result
      ? { bucket: d.outputs.bucket, key: d.outputs.result }
      : null);
    const logRef = d.artifacts?.log || (d.outputs?.log
      ? { bucket: d.outputs.bucket, key: d.outputs.log }
      : null);
    const logReason = d.logMeta?.reason || d.artifacts?.log?.reason;
    const resultReason = d.resultMeta?.reason || d.artifacts?.result?.reason;
    const staleNote = !isGui && (logReason === "job_gone" || resultReason === "job_gone" || logReason === "object_missing" || resultReason === "object_missing")
      ? `<p class="poll-note">日志/结果对象已不在（队列任务或 FS 对象过期）。键仍留在任务账里，点开可看原因；需要内容请重跑。</p>`
      : "";
    const canOpenResult = !isGui && (Boolean(d.resultText) || Boolean(resultRef?.key));
    const canOpenLog = !isGui && (Boolean(d.logText) || Boolean(logRef?.key));

    const formatBody = (text) => {
      if (!text) return "";
      try {
        return escapeHtml(JSON.stringify(JSON.parse(text), null, 2));
      } catch {
        return escapeHtml(text);
      }
    };

    const logBlock = d.logText
      ? `<div class="detail-stream"><h3>日志</h3><pre>${formatBody(d.logText)}</pre></div>`
      : "";
    const resultBlock = d.resultText
      ? `<div class="detail-stream"><h3>结果</h3><pre>${formatBody(d.resultText)}</pre></div>`
      : "";
    const artifactActions = (!isGui && (canOpenResult || canOpenLog))
      ? `<div class="row-actions artifact-actions">
          ${canOpenResult ? `<button type="button" class="secondary" data-open-artifact="result">查看结果</button>` : ""}
          ${canOpenLog ? `<button type="button" class="secondary" data-open-artifact="log">查看日志</button>` : ""}
        </div>`
      : "";

    const rows = [
      detailTextRow("编号", d.id),
      detailTextRow("追踪", d.traceId || d.record?.traceId),
      detailTextRow("程序", d.program),
      detailTextRow("清单", d.programPath),
      detailRow("运行状态", `<span class="status-pill ${taskClass(d)}">${taskPhrase(d)}</span>`),
      detailTextRow("类型", isGui ? "本机 GUI" : (d.source === "stardust" ? "分布式任务" : "任务记录")),
      detailTextRow("界面", ui.kind),
      detailTextRow("显示面", ui.display),
      ui.url
        ? detailRow("入口", `<a href="${escapeAttr(ui.url)}" target="_blank" rel="noopener">打开</a>`)
        : "",
      detailTextRow("RFB", ui.rfbPort != null ? String(ui.rfbPort) : ""),
      !isGui ? detailTextRow("命令", rt.command) : "",
      !isGui && rt.attempt != null
        ? detailTextRow("尝试", `${rt.attempt}/${rt.maxAttempts ?? "?"}`)
        : "",
      !isGui && rt.exitCode != null ? detailTextRow("退出码", String(rt.exitCode)) : "",
      !isGui ? detailTextRow("错误", rt.lastError) : "",
      detailTextRow("创建", created ? fmtTime(created) : ""),
      detailTextRow("阶段耗时", stageText),
      !isGui ? detailTextRow("更新", rt.updatedAt ? fmtTime(rt.updatedAt) : "") : "",
      !isGui && rt.timeoutSec != null ? detailTextRow("超时", `${rt.timeoutSec}s`) : "",
      detailTextRow("节点", d.node),
      detailRow(
        "账货",
        `<span class="${d.cargo?.phrase === "账货可读" ? "ok" : "warn"}">${escapeHtml(d.cargo?.phrase || "—")}</span>`,
      ),
      resultRef?.key
        ? detailRow(
          "结果键",
          `<button type="button" class="linkish" data-open-artifact="result">${escapeHtml(resultRef.key)}</button>`,
        )
        : "",
      logRef?.key
        ? detailRow(
          "日志键",
          `<button type="button" class="linkish" data-open-artifact="log">${escapeHtml(logRef.key)}</button>`,
        )
        : "",
      (d.cargo?.files || 0) > 0
        ? detailTextRow("文件齐全", `${d.cargo.filesOk}/${d.cargo.files}`)
        : "",
      (d.files?.length)
        ? detailRow(
          "输出文件",
          d.files.map((f) =>
            `<button type="button" class="linkish" data-open-file="${escapeAttr(f.bucket)}/${escapeAttr(f.key)}">${escapeHtml(f.bucket)}/${escapeHtml(f.key)}</button>`
          ).join("<br/>"),
        )
        : "",
      (d.inputs?.length)
        ? detailRow(
          "输入文件",
          d.inputs.map((f) =>
            `<button type="button" class="linkish" data-open-file="${escapeAttr(f.bucket)}/${escapeAttr(f.key)}">${escapeHtml(f.bucket)}/${escapeHtml(f.key)}</button>`
          ).join("<br/>"),
        )
        : "",
    ].filter(Boolean).join("");

    detailEl.innerHTML = `${liveNote}${modeNote}${staleNote}<div class="detail-kv">${rows}</div>${artifactActions}${resultBlock}${logBlock}`;
    detailEl.dataset.jobId = d.id || id;
    if (resultRef?.bucket) detailEl.dataset.resultBucket = resultRef.bucket;
    if (resultRef?.key) detailEl.dataset.resultKey = resultRef.key;
    if (logRef?.bucket) detailEl.dataset.logBucket = logRef.bucket;
    if (logRef?.key) detailEl.dataset.logKey = logRef.key;
    selectedLive = Boolean(rt.live);
    ensurePoll();
    syncChrome();
  }

  async function rerunTask(id) {
    const body = await api(`/api/tasks/${encodeURIComponent(id)}/rerun`, { method: "POST" });
    if (body?.ui) showUi(body.ui);
    submitOut.hidden = false;
    submitOut.textContent = JSON.stringify(body, null, 2);
    await refreshTasks();
    await refreshStatus();
    return body;
  }

  async function deleteTask(id) {
    if (!confirm(`删除任务 ${id}？会取消队列任务并删掉记录。`)) return;
    const body = await api(`/api/tasks/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (selectedId === id) {
      selectedId = null;
      selectedLive = false;
      detailPanel.hidden = true;
      ensurePoll();
      syncChrome();
    }
    submitOut.hidden = false;
    submitOut.textContent = JSON.stringify(body, null, 2);
    await refreshTasks();
    await refreshStatus();
  }

  function renderOpsAudit() {
    const q = opsAuditQuery.trim().toLowerCase();
    const list = (cachedAuditEntries || []).filter((row) => {
      if (!q) return true;
      const hay = `${row.action || ""} ${row.target || ""} ${row.actor || ""} ${row.error || ""}`.toLowerCase();
      return hay.includes(q);
    });
    if (!list.length) {
      opsAuditEl.innerHTML = `<li class="muted" style="padding:0.5rem 0">${q ? "没有匹配的审计记录" : "暂无审计记录"}</li>`;
      return;
    }
    opsAuditEl.innerHTML = list.slice(0, 60).map((row) => {
      const ok = row.ok !== false;
      const pill = `<span class="status-pill ${ok ? "ok" : "bad"}">${ok ? "通过" : "拒绝"}</span>`;
      const at = row.at ? fmtTime(row.at) : "";
      const errHtml = row.error ? `<div class="audit-err">${escapeHtml(row.error)}</div>` : "";
      return `<li class="audit-row">${pill}<div class="audit-target"><span class="audit-act">${escapeHtml(row.action || "—")}</span> · ${escapeHtml(row.target || "—")}${row.actor ? ` (${escapeHtml(row.actor)})` : ""}</div><span class="audit-time">${escapeHtml(at)}</span>${errHtml}</li>`;
    }).join("");
  }

  opsAuditSearchEl.addEventListener("input", () => {
    opsAuditQuery = opsAuditSearchEl.value || "";
    renderOpsAudit();
  });

  async function refreshPrograms() {
    try {
      const data = await api("/api/programs");
      const list = Array.isArray(data?.programs) ? data.programs : [];
      if (!list.length) return;
      const sel = document.getElementById("program") as HTMLSelectElement | null;
      if (!sel) return;
      const cur = sel.value;
      sel.innerHTML = list.map((p) => {
        const tag = p.gui ? "GUI" : "批任务";
        const label = p.description ? `${p.name} · ${p.description}` : `${p.name} · ${tag}`;
        return `<option value="${escapeAttr(p.path)}">${escapeHtml(label)}</option>`;
      }).join("");
      if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
    } catch {
      // 保留默认清单
    }
  }

  async function refreshOps() {
    const [workersRes, planRes, scaleRes, auditRes, pfRes, quotaRes, usersRes, backupsRes] = await Promise.allSettled([
      api("/api/workers"),
      api("/api/health-plan"),
      api("/api/scale"),
      api("/api/audit?limit=60"),
      api("/api/preflight"),
      api("/api/quota"),
      api("/api/admin/users"),
      api("/api/backups"),
    ]);

    if (pfRes.status === "fulfilled") {
      const pf = pfRes.value || {};
      const items = Array.isArray(pf.items) ? pf.items : [];
      opsPreflightMetaEl.textContent = pf.ready
        ? `全部通过（阻塞 ${pf.blockers ?? 0} / 警告 ${pf.warnings ?? 0}）`
        : `未通过（阻塞 ${pf.blockers ?? 0} / 警告 ${pf.warnings ?? 0}）`;
      opsPreflightEl.classList.remove("muted");
      opsPreflightEl.innerHTML = items.map((it) => `
        <div class="pf-item">
          <span class="pf-dot ${escapeAttr(it.level || "ok")}"></span>
          <div class="pf-text">
            <div class="pf-title">${escapeHtml(it.title || it.id)}</div>
            <div class="pf-detail">${escapeHtml(it.detail || "")}</div>
          </div>
        </div>
      `).join("");
    } else {
      opsPreflightEl.innerHTML = `<p class="muted">门禁自检暂不可用</p>`;
    }

    if (quotaRes.status === "fulfilled") {
      const qData = quotaRes.value || {};
      const q = qData.quota || {};
      const u = qData.usage || {};
      opsQuotaMetaEl.textContent = `命名空间 ${qData.namespace || "mos"}`;
      opsQuotaEl.classList.remove("muted");
      const fmtLim = (v) => (v != null ? String(v) : "不限");
      opsQuotaEl.innerHTML = `
        <div class="ops-metric-card"><span class="k">并发任务</span><span class="v">${escapeHtml(String(u.running ?? 0))} / ${escapeHtml(fmtLim(q.concurrent))}</span></div>
        <div class="ops-metric-card"><span class="k">CPU 核时</span><span class="v">${escapeHtml(String(u.cpuHours ?? 0))} / ${escapeHtml(fmtLim(q.cpuHours))}</span></div>
        <div class="ops-metric-card"><span class="k">GPU 时</span><span class="v">${escapeHtml(String(u.gpuHours ?? 0))} / ${escapeHtml(fmtLim(q.gpuHours))}</span></div>
        <div class="ops-metric-card"><span class="k">存储 (MiB)</span><span class="v">${escapeHtml(String(u.storageMiB ?? 0))} / ${escapeHtml(fmtLim(q.storageMiB))}</span></div>
      `;
      (document.getElementById("q-concurrent") as HTMLInputElement).value = q.concurrent != null ? String(q.concurrent) : "";
      (document.getElementById("q-cpu") as HTMLInputElement).value = q.cpuHours != null ? String(q.cpuHours) : "";
      (document.getElementById("q-gpu") as HTMLInputElement).value = q.gpuHours != null ? String(q.gpuHours) : "";
      (document.getElementById("q-storage") as HTMLInputElement).value = q.storageMiB != null ? String(q.storageMiB) : "";
    } else {
      opsQuotaEl.innerHTML = `<p class="muted">配额暂不可用</p>`;
    }

    if (usersRes.status === "fulfilled") {
      const uData = usersRes.value || {};
      const users = Array.isArray(uData.users) ? uData.users : [];
      opsUsersMetaEl.textContent = `共 ${users.length} 个登录账号`;
      opsUsersEl.classList.remove("muted");
      opsUsersEl.innerHTML = users.length
        ? users.map((u) => `
          <li class="audit-row">
            <span class="status-pill ${u.role === "ops" ? "ok" : u.role ? "live" : "dim"}">${escapeHtml(u.role || "未授权")}</span>
            <div class="audit-target"><span class="audit-act">${escapeHtml(u.name)}</span></div>
            <div class="ops-row-actions">
              <select class="role-select" data-grant-subject="${escapeAttr(u.name)}">
                <option value="" ${!u.role ? "selected" : ""}>无权限</option>
                <option value="read" ${u.role === "read" ? "selected" : ""}>只读</option>
                <option value="submit" ${u.role === "submit" ? "selected" : ""}>提交者</option>
                <option value="ops" ${u.role === "ops" ? "selected" : ""}>运维</option>
              </select>
              <button type="button" class="ghost tiny" data-del-user="${escapeAttr(u.name)}">删除</button>
            </div>
          </li>
        `).join("")
        : `<li class="muted">暂无登录账号</li>`;
    } else {
      opsUsersEl.innerHTML = `<li class="muted">需要运维角色管理用户与权限</li>`;
    }

    if (backupsRes.status === "fulfilled") {
      const list = Array.isArray(backupsRes.value?.backups) ? backupsRes.value.backups : [];
      opsBackupsEl.classList.remove("muted");
      opsBackupsEl.innerHTML = list.length
        ? list.map((b) => {
          const kb = Math.max(1, Math.round((b.totalObjectBytes || 0) / 1024));
          return `
            <li class="audit-row">
              <span class="status-pill ${b.automatic ? "live" : "ok"}">${b.automatic ? "自动" : "基线"}</span>
              <div class="audit-target">
                <span class="audit-act">${escapeHtml(b.name)}</span>
                · 记录 ${b.recordsCount ?? 0} · 对象 ${b.objectsCount ?? 0} (${kb} KiB)
              </div>
              <div class="ops-row-actions">
                <span class="audit-time">${escapeHtml(fmtTime(b.createdAt))}</span>
                <button type="button" class="ghost tiny" data-verify-backup="${escapeAttr(b.name)}">SHA-256 验真</button>
              </div>
            </li>
          `;
        }).join("")
        : `<li class="muted">暂无备份</li>`;
    } else {
      opsBackupsEl.innerHTML = `<li class="muted">需要运维角色查看或执行备份</li>`;
    }

    if (workersRes.status === "fulfilled") {
      const data = workersRes.value || {};
      const host = data.host || {};
      const sum = data.summary || {};
      const plan = planRes.status === "fulfilled" ? planRes.value : null;
      const memText = host.memUsedPct != null ? `${Number(host.memUsedPct).toFixed(1)}%` : "—";
      const memCls = host.memUsedPct >= 92 ? "bad" : host.memUsedPct >= 85 ? "warn" : "ok";
      const diskText = host.diskFreePct != null ? `${Number(host.diskFreePct).toFixed(1)}%` : "—";
      const diskCls = host.diskFreePct <= 5 ? "bad" : host.diskFreePct <= 10 ? "warn" : "ok";
      const tlsText = host.tlsDaysLeft != null ? `${host.tlsDaysLeft} 天` : "未开启";
      const tlsCls = host.tlsDaysLeft != null ? (host.tlsDaysLeft <= 3 ? "bad" : host.tlsDaysLeft <= 10 ? "warn" : "ok") : "dim";
      const planText = plan?.status === "ok" || !plan?.steps?.length ? "全部健康" : `${plan.steps.length} 项待处理`;
      const planCls = plan?.status === "ok" || !plan?.steps?.length ? "ok" : "warn";

      opsHostEl.classList.remove("muted");
      opsHostEl.innerHTML = `
        <div class="ops-metric-card"><span class="k">在线工人</span><span class="v ok">${sum.online ?? 0} / ${sum.total ?? 0}</span><span class="s">满载 ${sum.busy ?? 0} · 排空 ${sum.draining ?? 0} · 离线 ${sum.offline ?? 0}</span></div>
        <div class="ops-metric-card"><span class="k">本机内存使用</span><span class="v ${memCls}">${memText}</span><span class="s">告警阈值 85% / 92%</span></div>
        <div class="ops-metric-card"><span class="k">磁盘剩余空间</span><span class="v ${diskCls}">${diskText}</span><span class="s">告警阈值 10% / 5%</span></div>
        <div class="ops-metric-card"><span class="k">TLS 证书剩余</span><span class="v ${tlsCls}">${tlsText}</span><span class="s">mTLS 双向认证</span></div>
        <div class="ops-metric-card"><span class="k">巡检结论</span><span class="v ${planCls}">${escapeHtml(planText)}</span><span class="s">${escapeHtml(plan?.summary || "四分部正常")}</span></div>
      `;

      const workers = Array.isArray(data.workers) ? data.workers : [];
      opsWorkersMetaEl.textContent = `共 ${workers.length} 台`;
      opsWorkersEl.classList.remove("muted");
      if (!workers.length) {
        opsWorkersEl.innerHTML = `<p class="muted">暂无在线工人</p>`;
      } else {
        opsWorkersEl.innerHTML = workers.map((w) => {
          const isDrain = Boolean(w.drain);
          const isOffline = Boolean(w.stale);
          const isBusy = !isOffline && !isDrain && (w.slots > 0) && ((w.active || 0) >= w.slots);
          const pillCls = isOffline ? "bad" : isDrain ? "warn" : isBusy ? "live" : "ok";
          const pillLabel = isOffline ? "离线" : isDrain ? "排空中" : isBusy ? "满载" : "在线";
          const slots = Number(w.slots || 0);
          const active = Number(w.active || 0);
          const pct = slots > 0 ? Math.min(100, Math.round((active / slots) * 100)) : 0;
          const skew = typeof w.skewMs === "number" ? `${Math.round(w.skewMs)}ms` : "—";
          const skewCls = typeof w.skewMs === "number" && Math.abs(w.skewMs) > 5000 ? "bad" : "";
          const labels = Array.isArray(w.labels) ? w.labels.filter((l) => !String(l).startsWith("mos:")).slice(0, 6).join(", ") : "";
          const btnLabel = isDrain ? "恢复接单" : "排空节点";
          const btnAct = isDrain ? "undrain" : "drain";
          return `
            <article class="worker-card">
              <div class="worker-head">
                <span class="worker-id">${escapeHtml(w.id || "—")}</span>
                <span class="status-pill ${pillCls}">${pillLabel}</span>
              </div>
              <div class="worker-meta">
                <span>槽位 <strong>${active}/${slots || "?"}</strong></span>
                <span>时钟偏差 <strong class="${skewCls}">${escapeHtml(skew)}</strong></span>
                ${w.os || w.arch ? `<span>${escapeHtml([w.os, w.arch].filter(Boolean).join("/"))}</span>` : ""}
              </div>
              <div class="slot-bar"><div class="slot-bar-fill" style="width:${pct}%"></div></div>
              <div class="worker-actions">
                <span class="muted" style="font-size:0.75rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(labels || "默认标签")}</span>
                <button type="button" class="ghost tiny" data-drain-worker="${escapeAttr(w.id || "")}" data-drain-act="${btnAct}">${btnLabel}</button>
              </div>
            </article>
          `;
        }).join("");
      }
    } else {
      opsHostEl.innerHTML = `<p class="bad">无法读取工人状态：${escapeHtml(workersRes.reason?.message || "")}</p>`;
    }

    if (scaleRes.status === "fulfilled") {
      const specs = Array.isArray(scaleRes.value?.specs) ? scaleRes.value.specs : [];
      opsCapacityEl.classList.remove("muted");
      opsCapacityEl.innerHTML = specs.length
        ? specs.map((sp) => `
          <div class="ops-metric-card">
            <span class="k">${escapeHtml(sp.label || sp.spec || "默认规格")}</span>
            <span class="v">${escapeHtml(String(sp.freeSlots ?? sp.free ?? 0))} 空闲 / ${escapeHtml(String(sp.totalSlots ?? sp.total ?? 0))}</span>
            <span class="s">在岗 ${escapeHtml(String(sp.workers ?? 0))} 台 · 排队 ${escapeHtml(String(sp.queued ?? 0))}</span>
          </div>
        `).join("")
        : `<p class="muted">暂无规格容量数据</p>`;
    } else {
      opsCapacityEl.innerHTML = `<p class="muted">容量统计暂不可用</p>`;
    }

    if (auditRes.status === "fulfilled") {
      cachedAuditEntries = Array.isArray(auditRes.value?.entries) ? auditRes.value.entries : [];
      opsAuditEl.classList.remove("muted");
      renderOpsAudit();
    } else {
      opsAuditEl.innerHTML = `<li class="muted" style="padding:0.5rem 0">需要运维角色查看审计记录（${escapeHtml(auditRes.reason?.message || "无权限")}）</li>`;
    }
  }

  opsQuotaForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const numOrUndef = (id) => {
      const v = (document.getElementById(id) as HTMLInputElement).value.trim();
      return v === "" ? undefined : Number(v);
    };
    try {
      await api("/api/quota", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          concurrent: numOrUndef("q-concurrent"),
          cpuHours: numOrUndef("q-cpu"),
          gpuHours: numOrUndef("q-gpu"),
          storageMiB: numOrUndef("q-storage"),
        }),
      });
      toast("配额已保存", "ok");
      await refreshOps();
    } catch (e) {
      toast(e.message, "bad");
    }
  });

  opsUserForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const nameEl = document.getElementById("u-name") as HTMLInputElement;
    const passEl = document.getElementById("u-pass") as HTMLInputElement;
    const roleEl = document.getElementById("u-role") as HTMLSelectElement;
    if (!nameEl.value.trim() || !passEl.value) {
      toast("请输入用户名和密码（至少 8 位）", "bad");
      return;
    }
    try {
      await api("/api/admin/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: nameEl.value.trim(), password: passEl.value, role: roleEl.value }),
      });
      nameEl.value = "";
      passEl.value = "";
      toast("账号与角色已保存", "ok");
      await refreshOps();
    } catch (e) {
      toast(e.message, "bad");
    }
  });

  opsUsersEl.addEventListener("change", async (ev) => {
    const sel = ev.target.closest("[data-grant-subject]") as HTMLSelectElement | null;
    if (!sel) return;
    const subject = sel.getAttribute("data-grant-subject");
    if (!subject) return;
    try {
      await api("/api/admin/grants", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ subject, role: sel.value }),
      });
      toast(`已更新 ${subject} 角色`, "ok");
      await refreshOps();
    } catch (e) {
      toast(e.message, "bad");
      await refreshOps();
    }
  });

  opsUsersEl.addEventListener("click", async (ev) => {
    const btn = ev.target.closest("[data-del-user]") as HTMLButtonElement | null;
    if (!btn) return;
    const name = btn.getAttribute("data-del-user");
    if (!name || !confirm(`确认删除账号 ${name} 并撤销其全部权限？`)) return;
    btn.disabled = true;
    try {
      await api(`/api/admin/users/${encodeURIComponent(name)}`, { method: "DELETE" });
      toast(`已删除 ${name}`, "ok");
      await refreshOps();
    } catch (e) {
      toast(e.message, "bad");
      btn.disabled = false;
    }
  });

  btnBackupNow.addEventListener("click", async () => {
    btnBackupNow.disabled = true;
    btnBackupNow.textContent = "备份中…";
    try {
      const res = await api("/api/backups", { method: "POST" });
      toast(`备份完成：${res.name}（对象 ${res.objectsCount}）`, "ok");
      await refreshOps();
    } catch (e) {
      toast(e.message, "bad");
    } finally {
      btnBackupNow.disabled = false;
      btnBackupNow.textContent = "立即全量备份";
    }
  });

  opsBackupsEl.addEventListener("click", async (ev) => {
    const btn = ev.target.closest("[data-verify-backup]") as HTMLButtonElement | null;
    if (!btn) return;
    const name = btn.getAttribute("data-verify-backup");
    if (!name) return;
    btn.disabled = true;
    btn.textContent = "校验中…";
    try {
      const res = await api(`/api/backups/${encodeURIComponent(name)}/verify`, { method: "POST" });
      toast(`SHA-256 校验通过：${res.verifiedFiles} 个文件完好`, "ok");
      btn.textContent = "校验通过";
    } catch (e) {
      toast(`校验失败：${e.message}`, "bad");
      btn.textContent = "校验失败";
    } finally {
      btn.disabled = false;
    }
  });

  opsWorkersEl.addEventListener("click", async (ev) => {
    const btn = ev.target.closest("[data-drain-worker]");
    if (!btn) return;
    const id = btn.getAttribute("data-drain-worker");
    const act = btn.getAttribute("data-drain-act");
    if (!id || !act) return;
    const drain = act === "drain";
    if (!confirm(drain ? `确认排空工人 ${id}？排空后不再领取新任务，在途任务照常跑完。` : `确认恢复工人 ${id} 接单？`)) {
      return;
    }
    btn.disabled = true;
    try {
      await api(`/api/workers/${encodeURIComponent(id)}/drain`, { method: drain ? "POST" : "DELETE" });
      toast(drain ? `已排空 ${id}` : `已恢复 ${id}`, "ok");
      await Promise.all([refreshOps(), refreshStatus()]);
    } catch (e) {
      toast(e.message, "bad");
      btn.disabled = false;
    }
  });

  document.getElementById("btn-refresh").addEventListener("click", async () => {
    const btn = document.getElementById("btn-refresh");
    btn.disabled = true;
    btn.classList.add("busy");
    btn.textContent = "…";
    try {
      const jobs = [refreshTasks(), refreshStatus(), refreshUploads()];
      if (currentTab === "ops") jobs.push(refreshOps());
      await Promise.all(jobs);
      toast("已刷新", "ok");
    } catch (e) {
      toast(e.message, "bad");
      tasksEl.innerHTML = `<li class="bad">${e.message}</li>`;
    } finally {
      btn.disabled = false;
      btn.classList.remove("busy");
      btn.textContent = "刷新";
    }
  });

  document.getElementById("btn-close-view").addEventListener("click", () => {
    viewPanel.hidden = true;
    viewFrame.removeAttribute("src");
    syncChrome();
  });

  document.getElementById("btn-close-detail").addEventListener("click", () => {
    detailPanel.hidden = true;
    selectedId = null;
    selectedLive = false;
    ensurePoll();
    syncChrome();
  });

  document.getElementById("btn-save-detail").addEventListener("click", async () => {
    if (!selectedId) return;
    detailOut.hidden = false;
    detailOut.textContent = "保存中…";
    try {
      const body = await api(`/api/tasks/${encodeURIComponent(selectedId)}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ note: detailNote.value }),
      });
      detailOut.textContent = JSON.stringify(body, null, 2);
      await openDetail(selectedId);
      await refreshTasks();
    } catch (e) {
      detailOut.textContent = e.message;
    }
  });

  document.getElementById("btn-rerun-detail").addEventListener("click", async () => {
    if (!selectedId) return;
    detailOut.hidden = false;
    detailOut.textContent = "重跑中…";
    try {
      const body = await rerunTask(selectedId);
      detailOut.textContent = JSON.stringify(body, null, 2);
      if (body?.job?.id) await openDetail(body.job.id);
    } catch (e) {
      detailOut.textContent = e.message;
    }
  });

  document.getElementById("btn-delete-detail").addEventListener("click", async () => {
    if (!selectedId) return;
    detailOut.hidden = false;
    detailOut.textContent = "删除中…";
    try {
      await deleteTask(selectedId);
    } catch (e) {
      detailOut.textContent = e.message;
    }
  });

  detailEl.addEventListener("click", async (ev) => {
    const fileBtn = ev.target.closest("[data-open-file]");
    if (fileBtn) {
      const ref = fileBtn.getAttribute("data-open-file") || "";
      const slash = ref.indexOf("/");
      if (slash < 0) return;
      await openArtifact({
        kind: "file",
        bucket: ref.slice(0, slash),
        key: ref.slice(slash + 1),
      });
      return;
    }
    const btn = ev.target.closest("[data-open-artifact]");
    if (!btn) return;
    const kind = btn.getAttribute("data-open-artifact") === "log" ? "log" : "result";
    const job = detailEl.dataset.jobId || selectedId || "";
    await openArtifact({
      kind,
      job,
      bucket: kind === "log" ? detailEl.dataset.logBucket : detailEl.dataset.resultBucket,
      key: kind === "log" ? detailEl.dataset.logKey : detailEl.dataset.resultKey,
    });
  });

  tasksEl.addEventListener("click", async (ev) => {
    if (ev.target.closest("[data-go-work]")) {
      showTab("work");
      return;
    }
    if (ev.target.closest("[data-clear-filter]")) {
      taskFilter = "all";
      taskQuery = "";
      if (taskSearchEl) taskSearchEl.value = "";
      localStorage.setItem("mos.task.filter", "all");
      renderTaskPage();
      return;
    }
    const uiLink = ev.target.closest("a[data-ui-url]");
    if (uiLink) {
      ev.preventDefault();
      showUi({
        url: uiLink.getAttribute("data-ui-url"),
        note: uiLink.getAttribute("data-ui-note") || "",
        kind: uiLink.getAttribute("data-ui-kind") || "",
      });
      return;
    }
    const btn = ev.target.closest("button[data-act]");
    if (!btn) return;
    const li = btn.closest("li[data-id]");
    const id = li?.getAttribute("data-id");
    if (!id) return;
    const act = btn.getAttribute("data-act");
    try {
      if (act === "view") await openDetail(id);
      if (act === "result") {
        btn.disabled = true;
        await openArtifact({ kind: "result", job: id });
        btn.disabled = false;
      }
      if (act === "rerun") {
        btn.disabled = true;
        await rerunTask(id);
        toast("已提交重跑", "ok");
        btn.disabled = false;
      }
      if (act === "delete") {
        await deleteTask(id);
        toast("已删除任务");
      }
    } catch (e) {
      toast(e.message, "bad");
      submitOut.hidden = false;
      submitOut.textContent = e.message;
      btn.disabled = false;
    }
  });

  function renderUploads(uploads) {
    const list = uploads || [];
    const current = inputFileEl.value;
    inputFileEl.innerHTML = `<option value="">不附带</option>` + list.map((u) =>
      `<option value="${escapeAttr(u.bucket)}/${escapeAttr(u.key)}">${escapeHtml(u.key)}（${u.bytes} 字节）</option>`
    ).join("");
    if (current) inputFileEl.value = current;
    uploadsEl.innerHTML = list.length
      ? list.map((u) => {
        const selected = current === `${u.bucket}/${u.key}` ? " selected" : "";
        return `<li class="upload-item${selected}">
          <button type="button" data-pick="${escapeAttr(u.bucket)}/${escapeAttr(u.key)}">
            <strong>${escapeHtml(u.key)}</strong>
            <span>${u.bytes} 字节${u.mime ? ` · ${escapeHtml(u.mime)}` : ""}</span>
          </button>
        </li>`;
      }).join("")
      : `<li class="empty-state">还没有上传。选文件后点交接。</li>`;
  }

  uploadsEl.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-pick]");
    if (!btn) return;
    const value = btn.getAttribute("data-pick");
    inputFileEl.value = value;
    uploadsEl.querySelectorAll(".upload-item").forEach((li) => {
      const pick = li.querySelector("[data-pick]")?.getAttribute("data-pick");
      li.classList.toggle("selected", pick === value);
    });
    const prog = document.getElementById("program");
    if (prog && prog.value.includes("echo")) prog.value = "programs/copy-file.json";
    toast(`已选输入 ${value.split("/").slice(1).join("/")}`, "ok");
  });

  async function refreshUploads() {
    const data = await api("/api/files");
    renderUploads(data.uploads || []);
  }

  function fileUrl(att) {
    const q = new URLSearchParams({ bucket: att.bucket, key: att.key });
    if (att.mime) q.set("mime", att.mime);
    return `/api/files/raw?${q}`;
  }

  function renderNeoMedia(attachments = []) {
    if (!attachments.length) return "";
    return `<div class="neo-media">${attachments.map((a) => {
      const mime = a.mime || "";
      const href = fileUrl(a);
      const label = escapeHtml(a.name || a.key);
      if (mime.startsWith("image/")) {
        return `<a href="${escapeAttr(href)}" target="_blank" rel="noopener"><img src="${escapeAttr(href)}" alt="${label}"/></a>`;
      }
      if (mime.startsWith("video/")) {
        return `<video controls preload="metadata" src="${escapeAttr(href)}"></video>`;
      }
      if (mime.startsWith("audio/")) {
        return `<audio controls preload="metadata" src="${escapeAttr(href)}"></audio>`;
      }
      return `<a href="${escapeAttr(href)}" target="_blank" rel="noopener">${label}</a>`;
    }).join("")}</div>`;
  }

  function renderPendingNeo() {
    if (!pendingNeoAttachments.length) {
      neoPendingEl.hidden = true;
      neoPendingEl.innerHTML = "";
      return;
    }
    neoPendingEl.hidden = false;
    neoPendingEl.innerHTML = pendingNeoAttachments.map((a, i) => {
      const kind = (a.mime || "").startsWith("image/")
        ? "图"
        : (a.mime || "").startsWith("video/")
          ? "视频"
          : (a.mime || "").startsWith("audio/")
            ? "音"
            : "文件";
      return `<span class="neo-chip" data-i="${i}"><span class="chip-name">${escapeHtml(kind)} · ${escapeHtml(a.name || a.key)}</span><button type="button" data-remove="${i}" aria-label="移除">×</button></span>`;
    }).join("");
  }

  neoPendingEl.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-remove]");
    if (!btn) return;
    const i = Number(btn.getAttribute("data-remove"));
    if (!Number.isFinite(i)) return;
    pendingNeoAttachments.splice(i, 1);
    renderPendingNeo();
  });

  function appendNeo(role, text, meta = "", attachments = []) {
    const div = document.createElement("div");
    div.className = `neo-bubble ${role}`;
    const cleaned = role === "assistant" ? cleanNeoReply(text) : (text || (attachments.length ? "" : "(空)"));
    let body;
    if (role === "assistant") {
      const folded = foldNeoRaw(cleaned);
      body = folded.mode === "html" ? folded.text : renderNeoMarkdown(folded.text);
    } else {
      body = escapeHtml(cleaned);
    }
    const metaHtml = meta
      ? `<div class="neo-head"><span class="meta">${escapeHtml(meta)}</span></div>`
      : "";
    div.innerHTML = `${metaHtml}<div class="neo-body">${body}</div>${renderNeoMedia(attachments)}`;
    neoLog.appendChild(div);
    neoLog.scrollTop = neoLog.scrollHeight;
  }

  function speakNeo(text) {
    if (!neoTtsEl.checked || !text || !("speechSynthesis" in window)) return;
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(String(text).replace(/[`*_#>\-\[\]()]/g, " ").slice(0, 800));
      u.lang = "zh-CN";
      speechSynthesis.speak(u);
    } catch {
      // ignore
    }
  }

  async function uploadNeoFiles(fileList) {
    const files = [...fileList];
    if (!files.length) return;
    btnNeoAttach.disabled = true;
    btnNeoAttach.textContent = "…";
    try {
      for (const file of files) {
        const form = new FormData();
        form.append("file", file, file.name);
        const body = await api("/api/files", { method: "POST", body: form });
        pendingNeoAttachments.push({
          bucket: body.bucket,
          key: body.key,
          bytes: body.bytes,
          mime: body.mime || file.type || undefined,
          name: body.name || file.name,
        });
      }
      renderPendingNeo();
      await refreshUploads().catch(() => {});
    } finally {
      btnNeoAttach.disabled = false;
      btnNeoAttach.textContent = "附件";
    }
  }

  btnNeoAttach.addEventListener("click", () => neoFileEl.click());
  neoFileEl.addEventListener("change", async () => {
    const files = neoFileEl.files;
    neoFileEl.value = "";
    if (!files?.length) return;
    try {
      await uploadNeoFiles(files);
    } catch (e) {
      appendNeo("assistant", e.message, "上传失败");
    }
  });

  function stopNeoMic() {
    neoListening = false;
    btnNeoMic.classList.remove("live");
    btnNeoMic.textContent = "说";
    try {
      neoRecognition?.stop();
    } catch {
      // ignore
    }
  }

  function startNeoMic() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      appendNeo("assistant", "这台浏览器还不支持语音识别。可用附件上传音频，或直接打字。", "语音");
      return;
    }
    if (neoListening) {
      stopNeoMic();
      return;
    }
    neoRecognition = new SR();
    neoRecognition.lang = "zh-CN";
    neoRecognition.interimResults = true;
    neoRecognition.continuous = false;
    neoListening = true;
    btnNeoMic.classList.add("live");
    btnNeoMic.textContent = "停";
    let finalText = "";
    neoRecognition.onresult = (ev) => {
      let interim = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const chunk = ev.results[i][0]?.transcript || "";
        if (ev.results[i].isFinal) finalText += chunk;
        else interim += chunk;
      }
      neoInput.value = `${finalText}${interim}`.trim();
    };
    neoRecognition.onerror = () => stopNeoMic();
    neoRecognition.onend = () => stopNeoMic();
    try {
      neoRecognition.start();
    } catch (e) {
      stopNeoMic();
      appendNeo("assistant", e.message || "麦克风打不开。", "语音");
    }
  }

  btnNeoMic.addEventListener("click", () => startNeoMic());

  document.getElementById("btn-upload").addEventListener("click", async () => {
    const input = document.getElementById("upload-file");
    const file = input.files?.[0];
    if (!file) {
      uploadOut.hidden = false;
      uploadOut.textContent = "先选一个文件。";
      return;
    }
    uploadOut.hidden = false;
    uploadOut.textContent = "上传中…";
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      const body = await api("/api/files", { method: "POST", body: form });
      uploadOut.textContent = JSON.stringify(body, null, 2);
      inputFileEl.value = `${body.bucket}/${body.key}`;
      await refreshUploads();
      await refreshStatus();
      toast(`已交接 ${body.key}`, "ok");
    } catch (e) {
      uploadOut.textContent = e.message;
      toast(e.message, "bad");
    }
  });

  document.getElementById("btn-submit").addEventListener("click", async () => {
    const program = document.getElementById("program").value;
    const selected = inputFileEl.value;
    const payload = { program };
    if (selected) {
      const slash = selected.indexOf("/");
      const bucket = selected.slice(0, slash);
      const key = selected.slice(slash + 1);
      payload.inputs = [{ bucket, key }];
      if (program.includes("copy-file")) {
        payload.files = [{ bucket, key: `out-${key}` }];
      }
    }
    submitOut.hidden = false;
    submitOut.textContent = "提交中…";
    try {
      const body = await api("/api/submit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      submitOut.textContent = JSON.stringify(body, null, 2);
      await refreshTasks();
      await refreshStatus();
      toast(body?.job?.id ? `已提交 ${body.job.id}` : "已提交", "ok");
      if (body?.ui) showUi(body.ui);
      else if (body?.job?.id) await openDetail(body.job.id);
      else showTab("tasks");
    } catch (e) {
      submitOut.textContent = e.message;
      toast(e.message, "bad");
    }
  });

  document.getElementById("neo-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    stopNeoMic();
    const message = neoInput.value.trim();
    const attachments = pendingNeoAttachments.slice();
    if (!message && !attachments.length) return;
    appendNeo("user", message, attachments.length ? `${attachments.length} 个附件` : "", attachments);
    neoInput.value = "";
    pendingNeoAttachments = [];
    renderPendingNeo();
    btnNeo.disabled = true;
    btnNeoAttach.disabled = true;
    btnNeoMic.disabled = true;
    btnNeo.textContent = "…";
    try {
      const body = await api("/api/neo/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          message,
          session: neoSession,
          attachments,
          speak: neoTtsEl.checked,
        }),
      });
      if (body.session) {
        neoSession = body.session;
        localStorage.setItem("mos.neo.session", neoSession);
        neoSessionEl.textContent = neoSession;
      }
      const reply = cleanNeoReply(body.reply || "(没有回复)");
      appendNeo("assistant", reply, formatNeoMeta(body.role, body.tools));
      speakNeo(reply);
      await Promise.all([refreshTasks(), refreshStatus()]);
    } catch (e) {
      appendNeo("assistant", e.message, "错误");
    } finally {
      btnNeo.disabled = false;
      btnNeoAttach.disabled = false;
      btnNeoMic.disabled = false;
      btnNeo.textContent = "发送";
    }
  });

  function resetNeoWelcome() {
    neoLog.innerHTML = "";
    appendNeo(
      "assistant",
      "我是控制台值班 Neo。可问值班、任务、空间与上限；我会先看现状再用短结论回答。细节太长时可在气泡里展开。也支持语音、朗读与附件（先交到分布式FS）。",
      "Neo",
    );
  }

  document.getElementById("btn-neo-clear")?.addEventListener("click", () => {
    stopNeoMic();
    pendingNeoAttachments = [];
    renderPendingNeo();
    resetNeoWelcome();
    toast("已清屏");
  });

  resetNeoWelcome();

  showTab(["home", "tasks", "work", "ops", "neo"].includes(currentTab) ? currentTab : "home");

  refreshStatus().catch((e) => {
    statusEl.innerHTML = `<p class="bad">${e.message}</p>`;
    storageEl.innerHTML = `<p class="bad">${e.message}</p>`;
  });
  refreshTasks().catch((e) => {
    taskStatsEl.innerHTML = `<div class="task-stat"><span class="n bad">!</span><span class="l">统计失败</span></div>`;
    tasksEl.innerHTML = `<li class="bad">${e.message}</li>`;
    taskPagerEl.hidden = true;
  });
  refreshUploads().catch(() => {
    uploadsEl.innerHTML = `<li class="muted">上传列表暂不可用</li>`;
  });
  refreshPrograms().catch(() => {});
}
