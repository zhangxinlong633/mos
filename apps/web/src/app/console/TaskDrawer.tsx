"use client";

import { useEffect, useRef, useState } from "react";
import { apiFetch, fmtDuration, fmtTime, type TaskDetail } from "./api";

type Props = {
  taskId: string | null;
  onClose: () => void;
  onRerun: (id: string) => Promise<void>;
  onDelete: (id: string) => void;
  onToast: (msg: string, kind?: "ok" | "bad" | "") => void;
};

function statePill(t: TaskDetail): { cls: string; label: string } {
  const st = t.state || t.status || "";
  if (st === "succeeded") return t.verified ? { cls: "pill-ok", label: "已完成 · 已核实" } : { cls: "pill-warn", label: "已完成 · 待核实" };
  if (st === "running") return { cls: "pill-live", label: "运行中" };
  if (st === "queued" || st === "scheduled" || st === "submitted" || st === "verifying") return { cls: "pill-warn", label: t.statePhrase || "处理中" };
  if (st === "failed" || st === "rejected") return { cls: "pill-bad", label: "失败" };
  return { cls: "pill-dim", label: t.statePhrase || st || "未知" };
}

function pretty(text: string | undefined): string {
  if (!text) return "";
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

export function TaskDrawer({ taskId, onClose, onRerun, onDelete, onToast }: Props) {
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<"result" | "log" | "files">("result");
  const [liveLog, setLiveLog] = useState<string>("");
  const [following, setFollowing] = useState(false);
  const [note, setNote] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const esRef = useRef<EventSource | null>(null);

  const stopFollow = () => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
    setFollowing(false);
  };

  useEffect(() => {
    stopFollow();
    setLiveLog("");
    if (!taskId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const load = async () => {
      try {
        const d = await apiFetch<TaskDetail>(`/api/tasks/${encodeURIComponent(taskId)}`);
        if (cancelled) return;
        setDetail(d);
        setNote(d.ui?.note ?? "");
        if (d.runtime?.live) setTab("log");
      } catch (e) {
        if (!cancelled) onToast(e instanceof Error ? e.message : "加载任务失败", "bad");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    const timer = setInterval(() => {
      if (!cancelled) {
        void apiFetch<TaskDetail>(`/api/tasks/${encodeURIComponent(taskId)}`)
          .then((d) => {
            if (!cancelled) setDetail(d);
          })
          .catch(() => {});
      }
    }, 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
      stopFollow();
    };
  }, [taskId]);

  useEffect(() => {
    if (!taskId) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [taskId, onClose]);

  if (!taskId) return null;

  const toggleFollow = () => {
    if (following) {
      stopFollow();
      return;
    }
    const es = new EventSource(`/api/logs/follow?job=${encodeURIComponent(taskId)}`);
    esRef.current = es;
    setFollowing(true);
    setTab("log");
    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data) as { text?: string };
        if (typeof data.text === "string") setLiveLog(data.text);
      } catch {
        // ignore
      }
    };
    es.onerror = () => stopFollow();
  };

  const saveNote = async () => {
    setSavingNote(true);
    try {
      await apiFetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ note }),
      });
      onToast("备注已保存", "ok");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "保存失败", "bad");
    } finally {
      setSavingNote(false);
    }
  };

  const pill = detail ? statePill(detail) : { cls: "pill-dim", label: "加载中" };
  const stages = detail?.stages ?? {};
  const stageRows = [
    ["提交", stages.submitMs],
    ["排队", stages.queueMs],
    ["领取", stages.claimMs],
    ["执行", stages.runMs],
    ["上传", stages.uploadMs],
    ["核实", stages.verifyMs],
  ].filter(([, v]) => v != null) as [string, number][];

  const logContent = liveLog || detail?.logText || "";

  return (
    <div className="drawer-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="drawer" role="dialog" aria-label="任务详情">
        <div className="drawer-head">
          <div style={{ minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
              <span className="mono" style={{ fontWeight: 700, fontSize: "0.92rem" }}>{taskId}</span>
              <span className={`pill ${pill.cls}`}>{pill.label}</span>
            </div>
            <div className="card-sub" style={{ marginTop: "0.2rem" }}>
              {detail?.program || "分布式任务"}{detail?.node ? ` · 节点 ${detail.node}` : ""}
            </div>
          </div>
          <div style={{ display: "flex", gap: "0.4rem" }}>
            {detail?.canRerun ? (
              <button type="button" className="btn btn-sm" onClick={() => void onRerun(taskId)}>重跑</button>
            ) : null}
            <button type="button" className="btn btn-sm btn-danger" onClick={() => onDelete(taskId)}>删除</button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>关闭</button>
          </div>
        </div>

        <div className="drawer-body">
          {loading && !detail ? (
            <div className="text-muted">加载任务详情…</div>
          ) : detail ? (
            <>
              <div className="card" style={{ padding: "0.9rem 1rem" }}>
                <div className="grid-2" style={{ gap: "0.6rem 1rem", fontSize: "0.81rem" }}>
                  <div><span className="text-muted">程序：</span><strong>{detail.program || "—"}</strong></div>
                  <div><span className="text-muted">退出码：</span><span className="mono">{detail.runtime?.exitCode ?? "—"}</span></div>
                  <div><span className="text-muted">耗时：</span><span className="mono">{fmtDuration(detail.durationMs)}</span></div>
                  <div><span className="text-muted">账货状态：</span><span className={detail.cargo?.phrase === "账货可读" ? "text-ok" : "text-warn"}>{detail.cargo?.phrase || "—"}</span></div>
                  <div><span className="text-muted">创建时间：</span><span className="mono">{fmtTime(detail.runtime?.createdAt)}</span></div>
                  <div><span className="text-muted">更新时间：</span><span className="mono">{fmtTime(detail.runtime?.updatedAt)}</span></div>
                </div>
                {detail.runtime?.command ? (
                  <div style={{ marginTop: "0.65rem", fontSize: "0.78rem" }}>
                    <span className="text-muted">命令：</span>
                    <code className="mono" style={{ color: "var(--accent)", wordBreak: "break-all" }}>{detail.runtime.command}</code>
                  </div>
                ) : null}
                {detail.runtime?.lastError ? (
                  <div style={{ marginTop: "0.65rem", padding: "0.55rem 0.7rem", borderRadius: 8, background: "var(--bad-bg)", color: "#fda4af", fontSize: "0.8rem" }}>
                    错误：{detail.runtime.lastError}
                  </div>
                ) : null}
                {detail.ui?.url ? (
                  <div style={{ marginTop: "0.65rem" }}>
                    <a className="btn btn-sm btn-primary" href={detail.ui.url} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "none" }}>
                      打开 GUI 入口 ↗
                    </a>
                  </div>
                ) : null}
              </div>

              {stageRows.length > 0 ? (
                <div className="card" style={{ padding: "0.85rem 1rem" }}>
                  <div className="card-sub" style={{ marginBottom: "0.5rem" }}>全链路阶段耗时</div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "0.45rem" }}>
                    {stageRows.map(([k, v]) => (
                      <span key={k} className="pill pill-dim mono">{k} {fmtDuration(v)}</span>
                    ))}
                  </div>
                </div>
              ) : null}

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem", flexWrap: "wrap" }}>
                <div className="seg-tabs">
                  <button type="button" className={`seg-tab ${tab === "result" ? "active" : ""}`} onClick={() => setTab("result")}>结果</button>
                  <button type="button" className={`seg-tab ${tab === "log" ? "active" : ""}`} onClick={() => setTab("log")}>日志</button>
                  <button type="button" className={`seg-tab ${tab === "files" ? "active" : ""}`} onClick={() => setTab("files")}>
                    业务文件 ({detail.businessFiles?.length ?? 0})
                  </button>
                </div>
                {!taskId.startsWith("gui_") ? (
                  <button type="button" className={`btn btn-sm ${following ? "btn-primary" : ""}`} onClick={toggleFollow}>
                    {following ? "● 停止 SSE 追踪" : "实时追踪日志 (SSE)"}
                  </button>
                ) : null}
              </div>

              {tab === "result" ? (
                <pre className="code-block">{pretty(detail.resultText) || "（暂无结果输出）"}</pre>
              ) : null}
              {tab === "log" ? (
                <pre className="code-block">{pretty(logContent) || "（暂无日志输出）"}</pre>
              ) : null}
              {tab === "files" ? (
                <div style={{ display: "grid", gap: "0.65rem" }}>
                  {(detail.businessFiles ?? []).length === 0 ? (
                    <div className="text-muted" style={{ fontSize: "0.83rem" }}>此任务没有声明业务输出文件。</div>
                  ) : (detail.businessFiles ?? []).map((f) => (
                    <div key={`${f.bucket}/${f.key}`} className="card" style={{ padding: "0.75rem 0.9rem" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "0.4rem", fontSize: "0.8rem" }}>
                        <span className="mono">{f.bucket}/{f.key}</span>
                        <span className={`pill ${f.missing ? "pill-bad" : f.empty ? "pill-warn" : "pill-ok"}`}>
                          {f.missing ? "缺失" : f.empty ? "空文件" : "可读"}
                        </span>
                      </div>
                      {f.text ? <pre className="code-block" style={{ maxHeight: "22vh" }}>{pretty(f.text)}</pre> : null}
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="card" style={{ padding: "0.85rem 1rem" }}>
                <div className="field">
                  <span className="field-label">运维备注</span>
                  <div style={{ display: "flex", gap: "0.5rem" }}>
                    <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="记录排查说明或标签…" />
                    <button type="button" className="btn" disabled={savingNote} onClick={() => void saveNote()}>
                      {savingNote ? "保存中…" : "保存"}
                    </button>
                  </div>
                </div>
              </div>
            </>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
