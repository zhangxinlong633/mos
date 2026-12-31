"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  apiFetch,
  fmtTime,
  type ManagedServiceItem,
  type RtReleaseRecord,
  type ServicesResponse,
  type ShipAlertLevel,
  type ShipAlertState,
} from "./api";
import { RuntimeServicesPanel } from "./RuntimeServicesPanel";

type Props = {
  onAlertChanged?: (alert: ShipAlertState) => void;
  showToast: (text: string, kind?: "ok" | "bad" | "") => void;
};

const ALERT_META: Record<ShipAlertLevel, { label: string; cls: string; desc: string }> = {
  normal: { label: "NORMAL · 常规巡航", cls: "pill-ok", desc: "全舰共享算力池，科研、后勤与运维正常并行" },
  yellow: { label: "YELLOW · 警戒戒备", cls: "pill-warn", desc: "提高巡检频率，保持全部核心长驻服务热备" },
  "red-alert": { label: "RED ALERT · 红色战备", cls: "pill-bad", desc: "非关键科研服务降载，跨部门抢占低优算力并绝对保护维生/医疗" },
};

const CRIT_LABEL: Record<string, string> = {
  "mission-critical": "任务关键",
  essential: "核心民生",
  normal: "常规",
  sheddable: "战时可降载",
};

export function ServicesAlertView({ onAlertChanged, showToast }: Props) {
  const [data, setData] = useState<ServicesResponse | null>(null);
  const [rtReleases, setRtReleases] = useState<RtReleaseRecord[]>([]);
  const [busy, setBusy] = useState(false);

  // Alert transition form + Red Alert dry-run preview
  const [alertReason, setAlertReason] = useState("");
  const [dryRunPreview, setDryRunPreview] = useState<{
    level: ShipAlertLevel;
    desired: number;
    afterHealthy: number;
    healed: number;
    scaledDown: number;
    preemptedIds: string[];
    protectedUntouched: boolean;
  } | null>(null);

  // Create service form
  const [svcName, setSvcName] = useState("");
  const [svcNs, setSvcNs] = useState("ns/logistics");
  const [svcReplicas, setSvcReplicas] = useState(2);
  const [svcStateful, setSvcStateful] = useState(true);
  const [svcCrit, setSvcCrit] = useState<ManagedServiceItem["criticality"]>("essential");
  const [svcRedReplicas, setSvcRedReplicas] = useState("");

  // RTOS dual-approval release verification form
  const [rtVersion, setRtVersion] = useState("5.3.0-signed");
  const [rtSlot, setRtSlot] = useState<"A" | "B">("B");
  const [rtSig, setRtSig] = useState("ed25519:starship-ca-verified-signature");
  const [rtApprovers, setRtApprovers] = useState("captain-cooper, chief-engineer-brand");
  const [rtTolerate, setRtTolerate] = useState(true);

  const loadAll = useCallback(async () => {
    const [svcRes, rtRes] = await Promise.allSettled([
      apiFetch<ServicesResponse>("/api/services"),
      apiFetch<{ releases: RtReleaseRecord[] }>("/api/rt-releases"),
    ]);
    if (svcRes.status === "fulfilled") {
      setData(svcRes.value);
      onAlertChanged?.(svcRes.value.alert);
    }
    if (rtRes.status === "fulfilled") {
      setRtReleases(rtRes.value.releases ?? []);
    }
  }, [onAlertChanged]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const switchAlert = async (level: ShipAlertLevel) => {
    setBusy(true);
    try {
      const res = await apiFetch<{
        alert: ShipAlertState;
        plan: { totalHealed: number; totalScaledDown: number; totalAfterHealthy: number; totalDesired: number };
        preemptedIds: string[];
      }>("/api/alert-level", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ level, reason: alertReason.trim() || undefined }),
      });
      onAlertChanged?.(res.alert);
      setAlertReason("");
      setDryRunPreview(null);
      showToast(
        `已切换至 ${ALERT_META[level].label}（服务 ${res.plan.totalAfterHealthy}/${res.plan.totalDesired}，自愈 ${res.plan.totalHealed}，降载 ${res.plan.totalScaledDown}，跨部门抢占 ${res.preemptedIds.length}）`,
        level === "red-alert" ? "" : "ok",
      );
      await loadAll();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "切换警戒等级失败", "bad");
    } finally {
      setBusy(false);
    }
  };

  const previewRedAlert = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{
        plan: { totalDesired: number; totalAfterHealthy: number; totalHealed: number; totalScaledDown: number };
        preemptedIds: string[];
        protectedUntouched: boolean;
      }>("/api/alert-level", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ level: "red-alert", dryRun: true, reason: alertReason.trim() || "战备预演" }),
      });
      setDryRunPreview({
        level: "red-alert",
        desired: res.plan.totalDesired,
        afterHealthy: res.plan.totalAfterHealthy,
        healed: res.plan.totalHealed,
        scaledDown: res.plan.totalScaledDown,
        preemptedIds: res.preemptedIds,
        protectedUntouched: res.protectedUntouched,
      });
      showToast("Red Alert 影响预演完成（未修改集群状态）", "ok");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "预演失败", "bad");
    } finally {
      setBusy(false);
    }
  };

  const handleSeedShipPresets = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{ plan: { totalAfterHealthy: number; totalDesired: number } }>("/api/services", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ preset: "starship" }),
      });
      showToast(`已部署 6 大飞船标准长驻服务（健康副本 ${res.plan.totalAfterHealthy}/${res.plan.totalDesired}）`, "ok");
      await loadAll();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "部署预设失败", "bad");
    } finally {
      setBusy(false);
    }
  };

  const handleReconcileNow = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{ plan: { totalHealed: number; totalAfterHealthy: number; totalDesired: number; totalUnschedulable: number } }>(
        "/api/services/reconcile",
        { method: "POST" },
      );
      showToast(
        `巡检自愈完成：健康 ${res.plan.totalAfterHealthy}/${res.plan.totalDesired}，本次自愈 ${res.plan.totalHealed} 副本${res.plan.totalUnschedulable > 0 ? `，未调度 ${res.plan.totalUnschedulable}` : ""}`,
        res.plan.totalUnschedulable > 0 ? "bad" : "ok",
      );
      await loadAll();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "巡检失败", "bad");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateService = async (ev: FormEvent) => {
    ev.preventDefault();
    if (!svcName.trim()) {
      showToast("请填写服务名称", "bad");
      return;
    }
    setBusy(true);
    try {
      const alertReplicas = svcRedReplicas.trim() !== "" ? { "red-alert": Math.max(0, Number(svcRedReplicas) || 0) } : undefined;
      await apiFetch("/api/services", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: svcName.trim(),
          namespace: svcNs.trim() || "mos",
          replicas: svcReplicas,
          stateful: svcStateful,
          criticality: svcCrit,
          alertReplicas,
        }),
      });
      setSvcName("");
      showToast("长驻服务已保存并完成调度自愈", "ok");
      await loadAll();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "保存服务失败", "bad");
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteService = async (svc: ManagedServiceItem) => {
    setBusy(true);
    try {
      await apiFetch(`/api/services/${encodeURIComponent(svc.name)}?ns=${encodeURIComponent(svc.namespace)}`, {
        method: "DELETE",
      });
      showToast(`已移除服务 ${svc.namespace}/${svc.name}`, "ok");
      await loadAll();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "删除失败", "bad");
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyRtRelease = async (ev: FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    try {
      const approvers = rtApprovers.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
      const res = await fetch("/api/rt-releases/verify", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          version: rtVersion.trim(),
          slot: rtSlot,
          signature: rtSig.trim(),
          approvers,
          tolerateRt: rtTolerate,
        }),
      });
      const body = await res.json() as { ok?: boolean; result?: { reason?: string; matchedRtNodes?: number } };
      if (body.ok) {
        showToast(`硬实时 A/B 槽位 ${rtSlot} 校验通过（匹配 ${body.result?.matchedRtNodes ?? 0} 台 RTOS 控台）`, "ok");
      } else {
        showToast(`硬实时发布被拦截：${body.result?.reason || "策略不满足"}`, "bad");
      }
      await loadAll();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "校验请求失败", "bad");
    } finally {
      setBusy(false);
    }
  };

  const alert = data?.alert ?? { level: "normal" as ShipAlertLevel, reason: "常规巡航", updatedBy: "system", updatedAt: "" };
  const alertMeta = ALERT_META[alert.level];

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      {/* 0. 纯平台层：通用不掉线多副本常驻运行引擎（与业务解耦） */}
      <RuntimeServicesPanel showToast={showToast} />

      {/* 1. 全舰警戒状态机面板 */}
      <div className="card">
        <div className="card-head">
          <div>
            <h2 className="card-title">全舰警戒等级与跨部门算力联动（Unified Alert Control）</h2>
            <span className="card-sub">
              {alertMeta.desc} · 在线可调度节点 <strong className="mono">{data?.onlineNodes ?? 0}</strong> 台
            </span>
          </div>
          <span className={`pill ${alertMeta.cls}`}>{alertMeta.label}</span>
        </div>

        <div style={{ display: "grid", gap: "0.8rem" }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.6rem", alignItems: "center" }}>
            <input
              className="input"
              style={{ flex: "1 1 240px" }}
              value={alertReason}
              onChange={(e) => setAlertReason(e.target.value)}
              placeholder="切换原因（例如：轨道变轨演练 / 4号舱失压应急响应）"
            />
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void switchAlert("normal")}>
              🟢 切回 NORMAL
            </button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void switchAlert("yellow")}>
              🟡 切换 YELLOW
            </button>
            <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void previewRedAlert()}>
              🔍 预演 Red Alert
            </button>
            <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void switchAlert("red-alert")}>
              🔴 触发 RED ALERT
            </button>
          </div>
          {dryRunPreview ? (
            <div style={{ padding: "0.65rem 0.85rem", borderRadius: 10, border: "1px solid rgba(248,113,113,0.35)", background: "rgba(248,113,113,0.08)", fontSize: "0.8rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
              <div>
                <strong>Red Alert 预演结果（只读未生效）：</strong>
                预计目标副本 <strong className="mono">{dryRunPreview.afterHealthy}/{dryRunPreview.desired}</strong> ·
                自愈 <strong className="mono">{dryRunPreview.healed}</strong> ·
                降载科研服务 <strong className="mono">{dryRunPreview.scaledDown}</strong> ·
                跨部门抢占低优任务 <strong className="mono">{dryRunPreview.preemptedIds.length}</strong> 件 ·
                维生/医疗受保护：<strong className="text-ok">{dryRunPreview.protectedUntouched ? "100% 安全" : "需检查"}</strong>
              </div>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDryRunPreview(null)}>关闭预演</button>
            </div>
          ) : null}
          <div className="text-muted" style={{ fontSize: "0.78rem", display: "flex", flexWrap: "wrap", gap: "1rem" }}>
            <span>当前原因：<strong>{alert.reason || "—"}</strong></span>
            <span>操作人：<span className="mono">{alert.updatedBy}</span></span>
            <span>时间：{fmtTime(alert.updatedAt)}</span>
            {alert.lastPreemptedCount != null ? (
              <span>上次联动：自愈 <strong>{alert.lastHealedCount ?? 0}</strong> · 降载 <strong>{alert.lastScaledDownCount ?? 0}</strong> · 跨部门抢占 <strong>{alert.lastPreemptedCount}</strong></span>
            ) : null}
          </div>
        </div>
      </div>

      {/* 2. 长驻业务服务（Service）统一编排与自愈 */}
      <div className="card">
        <div className="card-head">
          <div>
            <h2 className="card-title">长驻业务服务编排（WMS 仓库 · 万人人员/设备分配 · 医疗 · 通讯）</h2>
            <span className="card-sub">
              按物理区反亲和分散部署 ·{" "}
              {data?.reconciler?.enabled
                ? `自治后台巡检每 ${data.reconciler.intervalSec}s 运行（已巡检 ${data.reconciler.runs} 次 · 累计自愈 ${data.reconciler.totalHealed} 副本${data.reconciler.lastRunAt ? ` · 上次 ${fmtTime(data.reconciler.lastRunAt)}` : ""}）`
                : "自动巡检已关闭"}
            </span>
          </div>
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void handleSeedShipPresets()}>
              🚀 一键部署 6 大飞船标准服务
            </button>
            <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void handleReconcileNow()}>
              ♻ 立即巡检自愈
            </button>
          </div>
        </div>

        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>服务名</th>
                <th>命名空间</th>
                <th>类型 / 关键度</th>
                <th>健康 / 期望副本</th>
                <th>覆盖区</th>
                <th>战时策略</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {(data?.services ?? []).map((s) => {
                const ok = s.healthy >= s.desired;
                return (
                  <tr key={`${s.namespace}/${s.name}`}>
                    <td className="mono">
                      <div><strong>{s.name}</strong></div>
                      {s.instances.length > 0 ? (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.25rem", marginTop: "0.25rem" }}>
                          {s.instances.map((inst) => (
                            <span
                              key={inst.id}
                              className={`pill ${inst.online && inst.healthy ? "pill-ok" : "pill-bad"}`}
                              style={{ fontSize: "0.68rem", padding: "0.1rem 0.35rem" }}
                              title={`实例 ${inst.id} @ ${inst.nodeId}`}
                            >
                              {inst.nodeId}{inst.zone ? `@${inst.zone}` : ""}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </td>
                    <td className="mono">{s.namespace}</td>
                    <td>
                      <span className={`pill ${s.stateful ? "pill-live" : "pill-dim"}`} style={{ marginRight: "0.35rem" }}>
                        {s.stateful ? "有状态 ACID" : "无状态"}
                      </span>
                      <span className="text-muted" style={{ fontSize: "0.78rem" }}>{CRIT_LABEL[s.criticality] ?? s.criticality}</span>
                    </td>
                    <td className="mono">
                      <span className={`pill ${ok ? "pill-ok" : "pill-bad"}`}>{s.healthy} / {s.desired}</span>
                    </td>
                    <td className="mono">{s.zonesCovered}</td>
                    <td className="text-muted" style={{ fontSize: "0.78rem" }}>
                      {s.alertReplicas?.["red-alert"] != null ? `Red Alert → ${s.alertReplicas["red-alert"]} 副本` : "全量保活"}
                    </td>
                    <td>
                      <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void handleDeleteService(s)}>
                        移除
                      </button>
                    </td>
                  </tr>
                );
              })}
              {(data?.services ?? []).length === 0 ? (
                <tr><td colSpan={7} className="text-muted">尚未注册长驻服务，可点击右上角「一键部署 6 大飞船标准服务」或在下方新建。</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      {/* 3. 下半区：新建服务 + 硬实时双人审批 A/B 发布校验台 */}
      <div className="grid-2">
        <div className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title">新增 / 更新长驻服务</h2>
              <span className="card-sub">保存后立即按当前警戒等级调度并持久化至 dleveldb</span>
            </div>
          </div>
          <form onSubmit={handleCreateService} style={{ display: "grid", gap: "0.75rem" }}>
            <div className="grid-2">
              <label className="field">
                <span className="field-label">服务名称</span>
                <input className="input mono" value={svcName} onChange={(e) => setSvcName(e.target.value)} placeholder="例如 wms-inventory" />
              </label>
              <label className="field">
                <span className="field-label">部门命名空间</span>
                <input className="input mono" value={svcNs} onChange={(e) => setSvcNs(e.target.value)} placeholder="ns/logistics" />
              </label>
            </div>
            <div className="grid-3">
              <label className="field">
                <span className="field-label">常态副本数</span>
                <input className="input mono" type="number" min={1} max={64} value={svcReplicas} onChange={(e) => setSvcReplicas(Number(e.target.value) || 1)} />
              </label>
              <label className="field">
                <span className="field-label">Red Alert 副本（可选）</span>
                <input className="input mono" value={svcRedReplicas} onChange={(e) => setSvcRedReplicas(e.target.value)} placeholder="留空=保活，0=降载" />
              </label>
              <label className="field">
                <span className="field-label">关键度</span>
                <select className="input" value={svcCrit} onChange={(e) => setSvcCrit(e.target.value as ManagedServiceItem["criticality"])}>
                  <option value="mission-critical">任务关键</option>
                  <option value="essential">核心民生</option>
                  <option value="normal">常规</option>
                  <option value="sheddable">战时可降载</option>
                </select>
              </label>
            </div>
            <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", fontSize: "0.82rem", color: "var(--text-2)" }}>
              <input type="checkbox" checked={svcStateful} onChange={(e) => setSvcStateful(e.target.checked)} />
              <span>有状态强事务服务（ACID DB + S3DFS 快照托管）</span>
            </label>
            <button type="submit" className="btn btn-primary" disabled={busy}>保存并立即调度</button>
          </form>
        </div>

        <div className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title">硬实时（rt-deterministic）双人审批 A/B 发布校验</h2>
              <span className="card-sub">验证数字签名 + 双人审批 + 硬污点容忍（未授权直接拒排）</span>
            </div>
          </div>
          <form onSubmit={handleVerifyRtRelease} style={{ display: "grid", gap: "0.7rem" }}>
            <div className="grid-2">
              <label className="field">
                <span className="field-label">固件版本号</span>
                <input className="input mono" value={rtVersion} onChange={(e) => setRtVersion(e.target.value)} />
              </label>
              <label className="field">
                <span className="field-label">目标槽位</span>
                <select className="input mono" value={rtSlot} onChange={(e) => setRtSlot(e.target.value as "A" | "B")}>
                  <option value="B">Slot B（灰度备槽）</option>
                  <option value="A">Slot A（主运行槽）</option>
                </select>
              </label>
            </div>
            <label className="field">
              <span className="field-label">固件数字签名</span>
              <input className="input mono" value={rtSig} onChange={(e) => setRtSig(e.target.value)} />
            </label>
            <label className="field">
              <span className="field-label">审批人列表（至少 2 人，逗号分隔）</span>
              <input className="input mono" value={rtApprovers} onChange={(e) => setRtApprovers(e.target.value)} />
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", fontSize: "0.82rem", color: "var(--text-2)" }}>
              <input type="checkbox" checked={rtTolerate} onChange={(e) => setRtTolerate(e.target.checked)} />
              <span>携带 rt-deterministic:NoExecute 硬污点容忍声明</span>
            </label>
            <button type="submit" className="btn btn-primary" disabled={busy}>🔐 执行硬实时发布门禁校验</button>
          </form>

          {rtReleases.length > 0 ? (
            <div style={{ marginTop: "0.85rem", display: "grid", gap: "0.45rem" }}>
              <div className="card-sub">最近校验记录（{rtReleases.length} 条）</div>
              {rtReleases.slice(0, 5).map((r) => (
                <div key={r.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "0.78rem", padding: "0.4rem 0.55rem", background: "rgba(255,255,255,0.025)", borderRadius: 8 }}>
                  <div>
                    <span className="mono"><strong>{r.version}</strong> [Slot {r.slot}]</span>
                    <div className="text-muted">{r.approved ? `匹配 ${r.matchedRtNodes} 台 · 审批：${r.approvers.join(", ")}` : r.reason}</div>
                  </div>
                  <span className={`pill ${r.approved ? "pill-ok" : "pill-bad"}`}>{r.approved ? "放行" : "拦截"}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
