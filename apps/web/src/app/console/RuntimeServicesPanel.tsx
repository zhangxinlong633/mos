"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { apiFetch, fmtDuration, type RuntimeServiceView } from "./api";

type Props = {
  showToast: (text: string, kind?: "ok" | "bad" | "") => void;
};

export function RuntimeServicesPanel({ showToast }: Props) {
  const [services, setServices] = useState<RuntimeServiceView[]>([]);
  const [origin, setOrigin] = useState("");
  const [selfNode, setSelfNode] = useState("");
  const [busy, setBusy] = useState(false);
  const [inspectName, setInspectName] = useState<string | null>(null);

  // Pure domain-agnostic deployment form (business decides command/upstreams/health/route)
  const [name, setName] = useState("");
  const [mode, setMode] = useState<"command" | "upstreams">("command");
  const [cmdText, setCmdText] = useState("bun scripts/mos-model-echo.ts --host {HOST} --port {PORT} --model {SERVICE_NAME}");
  const [upstreamsText, setUpstreamsText] = useState("http://127.0.0.1:18100");
  const [replicas, setReplicas] = useState(2);
  const [healthPath, setHealthPath] = useState("/health");
  const [routePrefix, setRoutePrefix] = useState("");
  const [stripPrefix, setStripPrefix] = useState(true);
  const [artifactKey, setArtifactKey] = useState("");
  const [stateKey, setStateKey] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ services: RuntimeServiceView[]; origin: string; selfNodeId?: string }>("/api/runtime/services");
      setServices(res.services ?? []);
      setOrigin(res.origin || (typeof window !== "undefined" ? window.location.origin : ""));
      if (res.selfNodeId) setSelfNode(res.selfNodeId);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 6000);
    return () => clearInterval(t);
  }, [load]);

  const handleDeploy = async (ev: FormEvent) => {
    ev.preventDefault();
    if (!name.trim()) {
      showToast("请填写服务名", "bad");
      return;
    }
    setBusy(true);
    try {
      const payload: Record<string, unknown> = {
        name: name.trim(),
        replicas,
        healthPath: healthPath.trim() || undefined,
        routePrefix: routePrefix.trim() || undefined,
        stripPrefix,
        publicApi: true,
        ...(artifactKey.trim() ? { artifactKey: artifactKey.trim() } : {}),
        ...(stateKey.trim() ? { stateKey: stateKey.trim() } : {}),
      };
      if (mode === "command") {
        payload.command = cmdText.trim().split(/\s+/).filter(Boolean);
      } else {
        payload.upstreams = upstreamsText.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
      }
      await apiFetch("/api/runtime/services", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      setName("");
      setRoutePrefix("");
      setArtifactKey("");
      setStateKey("");
      showToast("多副本常驻服务已托管启动", "ok");
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "启动失败", "bad");
    } finally {
      setBusy(false);
    }
  };

  const handleScale = async (svcName: string, nextReplicas: number) => {
    setBusy(true);
    try {
      await apiFetch(`/api/runtime/services/${encodeURIComponent(svcName)}/scale`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ replicas: Math.max(0, nextReplicas) }),
      });
      showToast(`已无损调整 ${svcName} 副本数至 ${Math.max(0, nextReplicas)}`, "ok");
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "扩缩容失败", "bad");
    } finally {
      setBusy(false);
    }
  };

  const handleRollout = async (svcName: string) => {
    setBusy(true);
    try {
      const res = await apiFetch<{ replaced: number }>(`/api/runtime/services/${encodeURIComponent(svcName)}/rollout`, {
        method: "POST",
      });
      showToast(`无损滚动重启完成：先启后停替换 ${res.replaced} 个副本`, "ok");
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "滚动重启中止（已保留旧健康副本）", "bad");
    } finally {
      setBusy(false);
    }
  };

  const handleCheckpoint = async (svcName: string) => {
    setBusy(true);
    try {
      const res = await apiFetch<{ uploaded: boolean; bytes: number }>(`/api/runtime/services/${encodeURIComponent(svcName)}/checkpoint`, {
        method: "POST",
      });
      showToast(res.uploaded ? `已快照回存 ${svcName} 状态至 S3DFS（${res.bytes} B）` : `${svcName} 状态无变更，已跳过冗余上传`, "ok");
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "状态快照失败", "bad");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (svcName: string) => {
    setBusy(true);
    try {
      await apiFetch(`/api/runtime/services/${encodeURIComponent(svcName)}`, { method: "DELETE" });
      showToast(`已停止并移除 ${svcName}`, "ok");
      if (inspectName === svcName) setInspectName(null);
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "移除失败", "bad");
    } finally {
      setBusy(false);
    }
  };

  const inspected = services.find((s) => s.spec.name === inspectName) ?? null;

  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2 className="card-title">跨物理机“不掉线 + 多副本”运行底座（业务无关 · 分布式水平扩展）</h2>
          <span className="card-sub">
            提交一份 replicas 声明，全集群物理机自动跨区认领副本、租约注册发现、整机断电自动切备并在存活节点补齐{selfNode ? ` · 本机节点 ${selfNode}` : ""}
          </span>
        </div>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => void load()}>刷新</button>
      </div>

      <div className="table-wrap" style={{ marginBottom: "1rem" }}>
        <table className="tbl">
          <thead>
            <tr>
              <th>服务名 / 实时副本</th>
              <th>对外路由入口</th>
              <th>健康 / 期望</th>
              <th>请求 / 切备 / 均耗</th>
              <th>无损运维</th>
            </tr>
          </thead>
          <tbody>
            {services.map((s) => (
              <tr key={s.spec.name}>
                <td className="mono">
                  <div><strong>{s.spec.name}</strong></div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "0.25rem", marginTop: "0.25rem" }}>
                    {s.endpoints.map((ep) => (
                      <span
                        key={ep.id}
                        className={`pill ${ep.state === "ready" ? "pill-ok" : ep.state === "starting" ? "pill-warn" : "pill-bad"}`}
                        style={{ fontSize: "0.68rem", padding: "0.1rem 0.35rem" }}
                        title={`${ep.url} (${ep.nodeId}${ep.zone ? `@${ep.zone}` : ""})`}
                      >
                        {ep.nodeId}{ep.port ? `:${ep.port}` : ""}
                      </span>
                    ))}
                  </div>
                  {Object.keys(s.assignment?.byNode ?? {}).length > 1 ? (
                    <div className="text-muted" style={{ fontSize: "0.68rem", marginTop: "0.2rem" }}>
                      跨机分派：{Object.entries(s.assignment.byNode).map(([nid, c]) => `${nid}×${c}`).join(" · ")}
                    </div>
                  ) : null}
                  {(s.spec.artifact?.key || s.spec.state?.key) ? (
                    <div className="text-muted" style={{ fontSize: "0.68rem", marginTop: "0.2rem" }}>
                      {s.spec.artifact?.key ? `📦 ${s.spec.artifact.key}` : ""}{s.spec.artifact?.key && s.spec.state?.key ? " · " : ""}{s.spec.state?.key ? `💾 ${s.spec.state.key}` : ""}
                    </div>
                  ) : null}
                </td>
                <td className="mono" style={{ fontSize: "0.76rem" }}>
                  <code>{origin}{s.routePrefix}</code>
                </td>
                <td className="mono">
                  <span className={`pill ${s.phase === "ready" ? "pill-ok" : s.phase === "degraded" || s.phase === "starting" ? "pill-warn" : "pill-bad"}`}>
                    {s.clusterReadyReplicas} / {s.desiredReplicas}
                  </span>
                </td>
                <td className="mono text-muted" style={{ fontSize: "0.76rem" }}>
                  {s.stats.requests} 次 · 切备 {s.stats.failovers} · {s.stats.avgLatencyMs != null ? fmtDuration(s.stats.avgLatencyMs) : "—"}
                </td>
                <td>
                  <div style={{ display: "flex", gap: "0.3rem", flexWrap: "wrap" }}>
                    <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void handleScale(s.spec.name, s.spec.replicas + 1)}>+1 副本</button>
                    <button type="button" className="btn btn-sm" disabled={busy || s.spec.replicas <= 1} onClick={() => void handleScale(s.spec.name, s.spec.replicas - 1)}>-1</button>
                    <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void handleRollout(s.spec.name)}>♻ 滚动重启</button>
                    {s.spec.state?.key ? (
                      <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void handleCheckpoint(s.spec.name)}>💾 回存状态</button>
                    ) : null}
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => setInspectName(inspectName === s.spec.name ? null : s.spec.name)}>日志</button>
                    <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void handleDelete(s.spec.name)}>停用</button>
                  </div>
                </td>
              </tr>
            ))}
            {services.length === 0 ? (
              <tr><td colSpan={5} className="text-muted">尚未托管常驻进程。可在下方提交任意业务启动命令或外部上游地址，由平台提供多副本不掉线运行与自动切备路由。</td></tr>
            ) : null}
          </tbody>
        </table>
      </div>

      {inspected ? (
        <div style={{ marginBottom: "1rem", padding: "0.75rem", borderRadius: 10, background: "rgba(0,0,0,0.3)", border: "1px solid var(--border)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "0.4rem" }}>
            <strong className="mono">副本日志：{inspected.spec.name}</strong>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setInspectName(null)}>收起</button>
          </div>
          {(inspected.localView?.replicas ?? []).map((r) => (
            <div key={r.id} style={{ marginBottom: "0.45rem" }}>
              <div className="text-muted mono" style={{ fontSize: "0.72rem" }}>{r.id} · {r.endpoint} · pid={r.pid ?? "—"} · state={r.state}</div>
              <pre className="mono" style={{ fontSize: "0.71rem", maxHeight: 130, overflow: "auto", margin: 0, whiteSpace: "pre-wrap" }}>
                {r.logs.length ? r.logs.join("\n") : "（无输出）"}
              </pre>
            </div>
          ))}
          {(inspected.localView?.replicas ?? []).length === 0 ? (
            <div className="text-muted" style={{ fontSize: "0.76rem" }}>本机未承载该服务副本（由集群其他节点运行）。</div>
          ) : null}
        </div>
      ) : null}

      <form onSubmit={handleDeploy} style={{ display: "grid", gap: "0.7rem", paddingTop: "0.75rem", borderTop: "1px solid var(--border)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.5rem" }}>
          <strong style={{ fontSize: "0.86rem" }}>托管新的业务服务（业务自定启动命令与探活）</strong>
          <div className="seg-tabs">
            <button type="button" className={`seg-tab ${mode === "command" ? "active" : ""}`} onClick={() => setMode("command")}>托管本机进程</button>
            <button type="button" className={`seg-tab ${mode === "upstreams" ? "active" : ""}`} onClick={() => setMode("upstreams")}>挂载多节点上游 URL</button>
          </div>
        </div>
        <div className="grid-3">
          <label className="field">
            <span className="field-label">服务名称</span>
            <input className="input mono" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如 biz-api / gemma4 / wms" />
          </label>
          <label className="field">
            <span className="field-label">期望副本数</span>
            <input className="input mono" type="number" min={1} max={32} value={replicas} onChange={(e) => setReplicas(Number(e.target.value) || 1)} />
          </label>
          <label className="field">
            <span className="field-label">HTTP 探活路径</span>
            <input className="input mono" value={healthPath} onChange={(e) => setHealthPath(e.target.value)} placeholder="/health 或 /v1/models" />
          </label>
        </div>
        {mode === "command" ? (
          <>
            <label className="field">
              <span className="field-label">业务启动命令（支持 {"{HOST}"} {"{PORT}"} {"{ARTIFACT_DIR}"} {"{ARTIFACT_FILE}"} {"{STATE_DIR}"}）</span>
              <input className="input mono" value={cmdText} onChange={(e) => setCmdText(e.target.value)} />
            </label>
            <div className="grid-2">
              <label className="field">
                <span className="field-label">S3DFS 程序包键（可选，如 apps/my-app.tar.gz）</span>
                <input className="input mono" value={artifactKey} onChange={(e) => setArtifactKey(e.target.value)} placeholder="留空表示直接执行本机命令" />
              </label>
              <label className="field">
                <span className="field-label">S3DFS 状态快照键（可选，如 state/my-app/data.tar.gz）</span>
                <input className="input mono" value={stateKey} onChange={(e) => setStateKey(e.target.value)} placeholder="启动自动恢复、运行周期回存、停机落盘" />
              </label>
            </div>
          </>
        ) : (
          <label className="field">
            <span className="field-label">外部上游地址列表（逗号或换行分隔，自动健康摘除与轮询切备）</span>
            <input className="input mono" value={upstreamsText} onChange={(e) => setUpstreamsText(e.target.value)} />
          </label>
        )}
        <div style={{ display: "flex", gap: "0.75rem", alignItems: "center", flexWrap: "wrap" }}>
          <label className="field" style={{ flex: "1 1 200px" }}>
            <span className="field-label">对外路由前缀（默认 /svc/服务名）</span>
            <input className="input mono" value={routePrefix} onChange={(e) => setRoutePrefix(e.target.value)} placeholder="/svc/biz-api" />
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: "0.4rem", fontSize: "0.8rem", color: "var(--text-2)", marginTop: "1.1rem" }}>
            <input type="checkbox" checked={stripPrefix} onChange={(e) => setStripPrefix(e.target.checked)} />
            <span>转发时剥离路由前缀</span>
          </label>
          <button type="submit" className="btn btn-primary" disabled={busy} style={{ marginTop: "1.1rem" }}>
            🚀 启动多副本托管
          </button>
        </div>
      </form>
    </div>
  );
}
