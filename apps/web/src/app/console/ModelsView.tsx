"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  apiFetch,
  fmtDuration,
  fmtTime,
  type ModelEngine,
  type ModelStatusView,
  type PublicModelApiKey,
} from "./api";

type Props = {
  showToast: (text: string, kind?: "ok" | "bad" | "") => void;
};

const PHASE_BADGE: Record<ModelStatusView["phase"], { cls: string; text: string }> = {
  ready: { cls: "pill-ok", text: "就绪服务中" },
  starting: { cls: "pill-warn", text: "加载中…" },
  degraded: { cls: "pill-warn", text: "降级" },
  stopped: { cls: "pill-dim", text: "已停止" },
  error: { cls: "pill-bad", text: "异常" },
};

export function ModelsView({ showToast }: Props) {
  const [models, setModels] = useState<ModelStatusView[]>([]);
  const [keys, setKeys] = useState<PublicModelApiKey[]>([]);
  const [apiBase, setApiBase] = useState("");
  const [busy, setBusy] = useState(false);
  const [inspectModel, setInspectModel] = useState<string | null>(null);

  // Deploy form
  const [name, setName] = useState("gemma-4-e2b-it-4bit");
  const [engine, setEngine] = useState<ModelEngine>("mlx-lm");
  const [sourceKind, setSourceKind] = useState<"local" | "s3dfs" | "hf" | "ollama" | "url">("local");
  const [sourceRef, setSourceRef] = useState("/Users/bruce/git/llm/models/gemma-4-e2b-it-4bit");
  const [adapterPath, setAdapterPath] = useState("");
  const [replicas, setReplicas] = useState(1);
  const [maxTokens, setMaxTokens] = useState(512);
  const [publicApi, setPublicApi] = useState(true);

  // API key form
  const [keyName, setKeyName] = useState("");
  const [keyModels, setKeyModels] = useState("*");
  const [keyRpm, setKeyRpm] = useState(60);
  const [freshSecret, setFreshSecret] = useState<string | null>(null);

  // Live Playground
  const [playModel, setPlayModel] = useState("");
  const [playPrompt, setPlayPrompt] = useState("用两句话介绍一下 Matrix-OS 分布式操作系统。");
  const [playReply, setPlayReply] = useState("");
  const [playMeta, setPlayMeta] = useState("");
  const [playBusy, setPlayBusy] = useState(false);

  const loadAll = useCallback(async () => {
    const [mRes, kRes] = await Promise.allSettled([
      apiFetch<{ models: ModelStatusView[]; apiBase: string }>("/api/models"),
      apiFetch<{ keys: PublicModelApiKey[] }>("/api/models/keys"),
    ]);
    if (mRes.status === "fulfilled") {
      setModels(mRes.value.models ?? []);
      setApiBase(mRes.value.apiBase || `${window.location.origin}/v1`);
      if (!playModel && mRes.value.models?.length) {
        setPlayModel(mRes.value.models[0]!.spec.name);
      }
    }
    if (kRes.status === "fulfilled") {
      setKeys(kRes.value.keys ?? []);
    }
  }, [playModel]);

  useEffect(() => {
    void loadAll();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void loadAll();
    }, 6000);
    return () => clearInterval(t);
  }, [loadAll]);

  const handleDeploy = async (ev: FormEvent) => {
    ev.preventDefault();
    if (!name.trim()) {
      showToast("请填写模型名称", "bad");
      return;
    }
    setBusy(true);
    try {
      await apiFetch("/api/models", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          engine,
          sourceKind,
          sourceRef: sourceRef.trim(),
          ...(adapterPath.trim() ? { adapterPath: adapterPath.trim() } : {}),
          replicas,
          maxTokens,
          publicApi,
        }),
      });
      setPlayModel(name.trim());
      showToast(`已启动模型 ${name.trim()}，正在后台探活就绪…`, "ok");
      await loadAll();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "部署失败", "bad");
    } finally {
      setBusy(false);
    }
  };

  const handleRestart = async (modelName: string) => {
    setBusy(true);
    try {
      await apiFetch(`/api/models/${encodeURIComponent(modelName)}/restart`, { method: "POST" });
      showToast(`已触发模型 ${modelName} 重启`, "ok");
      await loadAll();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "重启失败", "bad");
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteModel = async (modelName: string) => {
    setBusy(true);
    try {
      await apiFetch(`/api/models/${encodeURIComponent(modelName)}`, { method: "DELETE" });
      showToast(`已停止并移除模型 ${modelName}`, "ok");
      if (inspectModel === modelName) setInspectModel(null);
      await loadAll();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "删除失败", "bad");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateKey = async (ev: FormEvent) => {
    ev.preventDefault();
    if (!keyName.trim()) {
      showToast("请填写密钥用途名称", "bad");
      return;
    }
    setBusy(true);
    try {
      const allowed = keyModels.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
      const res = await apiFetch<{ secret: string }>("/api/models/keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: keyName.trim(), models: allowed.length ? allowed : ["*"], rpmLimit: keyRpm }),
      });
      setFreshSecret(res.secret);
      setKeyName("");
      showToast("对外 API Key 已签发（仅展示这一次，请立即保存）", "ok");
      await loadAll();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "签发失败", "bad");
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeKey = async (id: string) => {
    setBusy(true);
    try {
      await apiFetch(`/api/models/keys/${encodeURIComponent(id)}`, { method: "DELETE" });
      showToast("API Key 已吊销", "ok");
      await loadAll();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "吊销失败", "bad");
    } finally {
      setBusy(false);
    }
  };

  const handlePlaygroundSend = async (ev: FormEvent) => {
    ev.preventDefault();
    const target = playModel.trim() || models[0]?.spec.name || "";
    if (!target || !playPrompt.trim()) {
      showToast("请先选择已部署模型并输入测试提示词", "bad");
      return;
    }
    setPlayBusy(true);
    setPlayReply("");
    setPlayMeta("请求中…");
    const t0 = performance.now();
    try {
      const res = await fetch("/v1/chat/completions", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: target,
          max_tokens: 512,
          messages: [{ role: "user", content: playPrompt.trim() }],
        }),
      });
      const json = await res.json() as {
        error?: { message?: string };
        choices?: { message?: { content?: string; reasoning?: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const ms = Math.round(performance.now() - t0);
      if (!res.ok) {
        setPlayReply(json.error?.message || `HTTP ${res.status}`);
        setPlayMeta(`失败 · ${ms}ms`);
      } else {
        const msg = json.choices?.[0]?.message;
        const text = msg?.content?.trim()
          ? msg.content
          : msg?.reasoning
            ? `[思考过程]\n${msg.reasoning}`
            : JSON.stringify(json, null, 2);
        setPlayReply(text);
        const u = json.usage;
        setPlayMeta(`200 OK · ${ms}ms${u ? ` · prompt=${u.prompt_tokens ?? 0} / completion=${u.completion_tokens ?? 0}` : ""}`);
        void loadAll();
      }
    } catch (e) {
      setPlayReply(e instanceof Error ? e.message : "调用失败");
      setPlayMeta("网络错误");
    } finally {
      setPlayBusy(false);
    }
  };

  const inspected = models.find((m) => m.spec.name === inspectModel) ?? null;
  const publicBase = typeof window !== "undefined" ? `${window.location.origin}/v1` : apiBase;
  const sampleModel = playModel || models[0]?.spec.name || "gemma-4-e2b-it-4bit";
  const sampleKey = freshSecret || "mos_sk_你的密钥";
  const curlExample = `curl ${publicBase}/chat/completions \\\n  -H "Authorization: Bearer ${sampleKey}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${sampleModel}","messages":[{"role":"user","content":"你好"}]}'`;

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      {/* 1. 已部署在线模型列表 */}
      <div className="card">
        <div className="card-head">
          <div>
            <h2 className="card-title">在线推理模型服务（OpenAI 兼容 API）</h2>
            <span className="card-sub">
              统一对外端点：<code className="mono">{publicBase}/chat/completions</code> · 自动多副本轮询、探活自愈与 SSE 流式透传
            </span>
          </div>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void loadAll()}>刷新状态</button>
        </div>

        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>模型名称</th>
                <th>引擎 / 来源</th>
                <th>状态 / 副本</th>
                <th>请求 / 平均延迟</th>
                <th>累计 Token</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {models.map((m) => {
                const badge = PHASE_BADGE[m.phase];
                return (
                  <tr key={m.spec.name}>
                    <td className="mono">
                      <div><strong>{m.spec.name}</strong></div>
                      {m.spec.adapterPath ? <div className="text-muted" style={{ fontSize: "0.7rem" }}>LoRA: {m.spec.adapterPath.split("/").pop()}</div> : null}
                    </td>
                    <td>
                      <span className="pill pill-live" style={{ marginRight: "0.35rem" }}>{m.spec.engine}</span>
                      <span className="text-muted mono" style={{ fontSize: "0.74rem" }}>{m.spec.source.kind}:{m.spec.source.ref.slice(-36)}</span>
                    </td>
                    <td>
                      <span className={`pill ${badge.cls}`}>{badge.text} {m.readyReplicas}/{m.totalReplicas}</span>
                      {m.replicas[0]?.port ? <div className="text-muted mono" style={{ fontSize: "0.7rem" }}>:{m.replicas.map((r) => r.port).filter(Boolean).join(",")}</div> : null}
                    </td>
                    <td className="mono">
                      {m.stats.requests} 次 / {m.stats.avgLatencyMs != null ? fmtDuration(m.stats.avgLatencyMs) : "—"}
                    </td>
                    <td className="mono text-muted">
                      in {m.stats.promptTokens} · out {m.stats.completionTokens}
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: "0.35rem", flexWrap: "wrap" }}>
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setInspectModel(inspectModel === m.spec.name ? null : m.spec.name)}>日志</button>
                        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void handleRestart(m.spec.name)}>重启</button>
                        <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void handleDeleteModel(m.spec.name)}>停用</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {models.length === 0 ? (
                <tr><td colSpan={6} className="text-muted">尚未部署在线模型。在下方填写模型路径（或一键填入本机 Gemma-4 MLX 模型）即可拉起并对外开放 /v1 API。</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>

        {inspected ? (
          <div style={{ marginTop: "0.85rem", padding: "0.75rem", borderRadius: 10, background: "rgba(0,0,0,0.32)", border: "1px solid var(--border)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "0.45rem" }}>
              <strong className="mono">副本运行日志：{inspected.spec.name}</strong>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setInspectModel(null)}>收起</button>
            </div>
            {inspected.replicas.map((r) => (
              <div key={r.id} style={{ marginBottom: "0.5rem" }}>
                <div className="text-muted mono" style={{ fontSize: "0.74rem", marginBottom: "0.25rem" }}>
                  {r.id} · {r.endpoint} · pid={r.pid ?? "—"} · phase={r.phase}{r.lastError ? ` · err=${r.lastError}` : ""}
                </div>
                <pre className="mono" style={{ fontSize: "0.72rem", maxHeight: 160, overflow: "auto", margin: 0, whiteSpace: "pre-wrap" }}>
                  {r.logs.length ? r.logs.join("\n") : "（暂无日志输出）"}
                </pre>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      {/* 2. 部署模型 + 在线推理测试台 */}
      <div className="grid-2">
        <div className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title">部署新模型</h2>
              <span className="card-sub">支持 MLX-LM（含 LoRA）、vLLM、llama.cpp、Ollama、S3DFS 权重与远程集群 URL</span>
            </div>
          </div>
          <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", marginBottom: "0.75rem" }}>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => {
                setName("gemma-4-e2b-it-4bit");
                setEngine("mlx-lm");
                setSourceKind("local");
                setSourceRef("/Users/bruce/git/llm/models/gemma-4-e2b-it-4bit");
                setAdapterPath("");
                setReplicas(1);
              }}
            >
              预填：本机 Gemma-4 E2B (MLX)
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => {
                setName("gemma-4-robot-arm");
                setEngine("mlx-lm");
                setSourceKind("local");
                setSourceRef("/Users/bruce/git/llm/models/gemma-4-e2b-it-4bit");
                setAdapterPath("/Users/bruce/git/llm/pilots/robot_arm_train/adapters/robot_arm_lora_v4");
                setReplicas(1);
              }}
            >
              预填：Gemma-4 + 机械臂 LoRA v4
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => {
                setName("smoke-echo");
                setEngine("builtin-echo");
                setSourceKind("local");
                setSourceRef("builtin");
                setAdapterPath("");
                setReplicas(2);
              }}
            >
              预填：零依赖冒烟验证 (2 副本)
            </button>
          </div>
          <form onSubmit={handleDeploy} style={{ display: "grid", gap: "0.75rem" }}>
            <div className="grid-2">
              <label className="field">
                <span className="field-label">对外模型名 (model)</span>
                <input className="input mono" value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label className="field">
                <span className="field-label">推理引擎</span>
                <select className="input mono" value={engine} onChange={(e) => setEngine(e.target.value as ModelEngine)}>
                  <option value="mlx-lm">mlx-lm (Apple Silicon MLX)</option>
                  <option value="llama-server">llama-server (GGUF)</option>
                  <option value="vllm">vllm (CUDA GPU)</option>
                  <option value="ollama">ollama</option>
                  <option value="builtin-echo">builtin-echo (内置验证)</option>
                  <option value="custom">custom (自定义命令)</option>
                </select>
              </label>
            </div>
            <div className="grid-3">
              <label className="field">
                <span className="field-label">权重来源</span>
                <select className="input" value={sourceKind} onChange={(e) => setSourceKind(e.target.value as typeof sourceKind)}>
                  <option value="local">本机路径</option>
                  <option value="s3dfs">S3DFS 对象键</option>
                  <option value="hf">HuggingFace</option>
                  <option value="url">远程推理 URL</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">副本数</span>
                <input className="input mono" type="number" min={1} max={8} value={replicas} onChange={(e) => setReplicas(Number(e.target.value) || 1)} />
              </label>
              <label className="field">
                <span className="field-label">默认最大 Token</span>
                <input className="input mono" type="number" min={64} max={32768} value={maxTokens} onChange={(e) => setMaxTokens(Number(e.target.value) || 512)} />
              </label>
            </div>
            <label className="field">
              <span className="field-label">模型路径 / S3DFS 键 / URL</span>
              <input className="input mono" value={sourceRef} onChange={(e) => setSourceRef(e.target.value)} />
            </label>
            <label className="field">
              <span className="field-label">LoRA 适配器路径（可选，mlx-lm --adapter-path）</span>
              <input className="input mono" value={adapterPath} onChange={(e) => setAdapterPath(e.target.value)} placeholder="留空表示基础模型" />
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", fontSize: "0.82rem", color: "var(--text-2)" }}>
              <input type="checkbox" checked={publicApi} onChange={(e) => setPublicApi(e.target.checked)} />
              <span>通过 /v1/chat/completions 与 /v1/models 向外提供 OpenAI 兼容 API 服务</span>
            </label>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? "部署中…" : "🚀 部署并拉起模型服务"}
            </button>
          </form>
        </div>

        <div className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title">在线推理测试台（直连 /v1/chat/completions）</h2>
              <span className="card-sub">{playMeta || "选择模型并发送对话测试实时推理接口"}</span>
            </div>
          </div>
          <form onSubmit={handlePlaygroundSend} style={{ display: "grid", gap: "0.75rem" }}>
            <label className="field">
              <span className="field-label">目标模型</span>
              <select className="input mono" value={playModel} onChange={(e) => setPlayModel(e.target.value)}>
                {models.map((m) => (
                  <option key={m.spec.name} value={m.spec.name}>
                    {m.spec.name} ({m.readyReplicas}/{m.totalReplicas} ready)
                  </option>
                ))}
                {models.length === 0 ? <option value="">（请先部署模型）</option> : null}
              </select>
            </label>
            <label className="field">
              <span className="field-label">用户输入</span>
              <textarea className="textarea" value={playPrompt} onChange={(e) => setPlayPrompt(e.target.value)} />
            </label>
            <button type="submit" className="btn btn-primary" disabled={playBusy || models.length === 0}>
              {playBusy ? "模型推理中…" : "⚡ 发送 API 推理请求"}
            </button>
          </form>
          {playReply ? (
            <pre className="mono" style={{ marginTop: "0.85rem", padding: "0.75rem", borderRadius: 10, background: "rgba(0,0,0,0.28)", border: "1px solid var(--border)", fontSize: "0.8rem", whiteSpace: "pre-wrap", maxHeight: 240, overflow: "auto" }}>
              {playReply}
            </pre>
          ) : null}
        </div>
      </div>

      {/* 3. 对外 API Key 管理与调用示例 */}
      <div className="grid-2">
        <div className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title">对外 API 密钥管理（mos_sk_...）</h2>
              <span className="card-sub">仅存 SHA-256 哈希，支持按模型白名单授权、RPM 限流与立即吊销</span>
            </div>
          </div>
          <form onSubmit={handleCreateKey} style={{ display: "grid", gap: "0.7rem", marginBottom: "0.85rem" }}>
            <div className="grid-3">
              <label className="field">
                <span className="field-label">密钥名称</span>
                <input className="input" value={keyName} onChange={(e) => setKeyName(e.target.value)} placeholder="如 biz-app-prod" />
              </label>
              <label className="field">
                <span className="field-label">允许模型（逗号分隔或 *）</span>
                <input className="input mono" value={keyModels} onChange={(e) => setKeyModels(e.target.value)} />
              </label>
              <label className="field">
                <span className="field-label">限流 (次/分)</span>
                <input className="input mono" type="number" min={1} max={6000} value={keyRpm} onChange={(e) => setKeyRpm(Number(e.target.value) || 60)} />
              </label>
            </div>
            <button type="submit" className="btn btn-primary" disabled={busy}>🔑 签发对外 API Key</button>
          </form>

          {freshSecret ? (
            <div style={{ marginBottom: "0.85rem", padding: "0.65rem 0.8rem", borderRadius: 10, border: "1px solid rgba(52,211,153,0.4)", background: "rgba(52,211,153,0.08)", fontSize: "0.78rem" }}>
              <div><strong>新签发 API Key（请立即复制，刷新后不再显示完整明文）：</strong></div>
              <code className="mono" style={{ wordBreak: "break-all" }}>{freshSecret}</code>
            </div>
          ) : null}

          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>名称 / 前缀</th>
                  <th>授权模型</th>
                  <th>限流</th>
                  <th>创建时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {keys.map((k) => (
                  <tr key={k.id}>
                    <td>
                      <div><strong>{k.name}</strong></div>
                      <div className="text-muted mono" style={{ fontSize: "0.72rem" }}>{k.prefix}</div>
                    </td>
                    <td className="mono" style={{ fontSize: "0.76rem" }}>{k.models.join(", ")}</td>
                    <td className="mono">{k.rpmLimit}/min</td>
                    <td className="text-muted" style={{ fontSize: "0.75rem" }}>{fmtTime(k.createdAt)}</td>
                    <td>
                      <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void handleRevokeKey(k.id)}>吊销</button>
                    </td>
                  </tr>
                ))}
                {keys.length === 0 ? <tr><td colSpan={5} className="text-muted">暂无对外 API Key</td></tr> : null}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title">外部系统接入示例（OpenAI SDK / curl）</h2>
              <span className="card-sub">任意支持 OpenAI 协议的应用、Agent 或脚本直接替换 base_url 即可接入</span>
            </div>
          </div>
          <pre className="mono" style={{ padding: "0.85rem", borderRadius: 10, background: "rgba(0,0,0,0.32)", border: "1px solid var(--border)", fontSize: "0.76rem", whiteSpace: "pre-wrap", overflow: "auto" }}>
            {curlExample}
          </pre>
        </div>
      </div>
    </div>
  );
}
