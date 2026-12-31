"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  apiFetch,
  fmtBytes,
  fmtDuration,
  fmtTime,
  fmtUptime,
  getActiveNamespace,
  setActiveNamespace,
  type AuditEntry,
  type BackupItem,
  type CronJobItem,
  type MeInfo,
  type PreflightReport,
  type ProgramInfo,
  type QuotaResponse,
  type ScaleSpec,
  type ShipAlertState,
  type StatusData,
  type StoredFile,
  type TaskView,
  type UsersResponse,
  type WorkersResponse,
} from "./api";
import { ModelsView } from "./ModelsView";
import { ServicesAlertView } from "./ServicesAlertView";
import { TaskDrawer } from "./TaskDrawer";
import "./console.css";

type NavSection = "overview" | "tasks" | "workspace" | "schedules" | "models" | "services" | "cluster" | "governance" | "audit" | "neo";

type ConfirmModal = {
  title: string;
  body: string;
  danger?: boolean;
  confirmLabel?: string;
  onConfirm: () => Promise<void>;
};

const QUICK_PRESETS = [
  { label: "系统快照", name: "sys-snapshot", shell: "uname -a && uptime && free -h && df -h /", mem: 128, timeout: 20 },
  { label: "Python 校验", name: "py-check", shell: "python3 -c 'import platform, os; print(platform.node(), os.cpu_count(), \"OK\")'", mem: 128, timeout: 20 },
  { label: "网络连通", name: "net-probe", shell: "hostname -f && ip -4 -o addr show | awk '{print $2, $4}'", mem: 128, timeout: 15 },
  { label: "64MiB OOM 隔离演练", name: "cgroup-oom-drill", shell: "python3 -c 'a = b\"x\" * (180 * 1024 * 1024); print(len(a))'", mem: 64, timeout: 20 },
];

const ROLE_LABELS: Record<string, string> = { read: "只读", submit: "提交者", ops: "运维" };

function taskStatusBadge(t: TaskView): { cls: string; text: string } {
  const st = t.state || t.status || "";
  if (st === "succeeded") return t.verified ? { cls: "pill-ok", text: "已完成" } : { cls: "pill-warn", text: "待核实" };
  if (st === "running") return { cls: "pill-live", text: "运行中" };
  if (st === "queued" || st === "scheduled" || st === "submitted" || st === "verifying") return { cls: "pill-warn", text: "排队中" };
  if (st === "failed" || st === "rejected") return { cls: "pill-bad", text: "失败" };
  return { cls: "pill-dim", text: st || "未知" };
}

function DonutChart({ segments }: { segments: { label: string; value: number; color: string }[] }) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  const r = 42;
  const c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "1.25rem", flexWrap: "wrap" }}>
      <svg width="112" height="112" viewBox="0 0 112 112" aria-label="任务状态分布">
        <circle cx="56" cy="56" r={r} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="13" />
        {total > 0 ? segments.map((seg) => {
          if (seg.value <= 0) return null;
          const dash = (seg.value / total) * c;
          const el = (
            <circle
              key={seg.label}
              cx="56"
              cy="56"
              r={r}
              fill="none"
              stroke={seg.color}
              strokeWidth="13"
              strokeDasharray={`${dash} ${c - dash}`}
              strokeDashoffset={-offset}
              transform="rotate(-90 56 56)"
            />
          );
          offset += dash;
          return el;
        }) : null}
        <text x="56" y="53" textAnchor="middle" fill="#f1f5f9" fontSize="18" fontWeight="700">{total}</text>
        <text x="56" y="69" textAnchor="middle" fill="#7c8ba1" fontSize="10">总任务</text>
      </svg>
      <div style={{ display: "grid", gap: "0.4rem", fontSize: "0.8rem" }}>
        {segments.map((s) => (
          <div key={s.label} style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <span style={{ width: 9, height: 9, borderRadius: 3, background: s.color, display: "inline-block" }} />
            <span className="text-muted" style={{ minWidth: 46 }}>{s.label}</span>
            <strong className="mono">{s.value}</strong>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function ConsoleApp() {
  const [nav, setNav] = useState<NavSection>("overview");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [me, setMe] = useState<MeInfo | null>(null);
  const [status, setStatus] = useState<StatusData | null>(null);
  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [workersData, setWorkersData] = useState<WorkersResponse | null>(null);
  const [scaleSpecs, setScaleSpecs] = useState<ScaleSpec[]>([]);
  const [preflight, setPreflight] = useState<PreflightReport | null>(null);
  const [quota, setQuota] = useState<QuotaResponse | null>(null);
  const [usersData, setUsersData] = useState<UsersResponse | null>(null);
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [programs, setPrograms] = useState<ProgramInfo[]>([]);
  const [files, setFiles] = useState<StoredFile[]>([]);
  const [crons, setCrons] = useState<CronJobItem[]>([]);
  const [shipAlert, setShipAlert] = useState<ShipAlertState | null>(null);
  const [cronId, setCronId] = useState("");
  const [cronMode, setCronMode] = useState<"interval" | "daily">("interval");
  const [cronInterval, setCronInterval] = useState(300);
  const [cronDailyAt, setCronDailyAt] = useState("02:00");
  const [cronWeekdays, setCronWeekdays] = useState(false);
  const [cronShell, setCronShell] = useState("uname -n && date -u");
  const [cronBusy, setCronBusy] = useState(false);
  const [activeNs, setActiveNs] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<{ msg: string; kind: "ok" | "bad" | "" } | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [confirmModal, setConfirmModal] = useState<ConfirmModal | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [pwdModalOpen, setPwdModalOpen] = useState(false);
  const [pwdOld, setPwdOld] = useState("");
  const [pwdNew, setPwdNew] = useState("");
  const [pwdBusy, setPwdBusy] = useState(false);

  // Tasks filters
  const [taskFilter, setTaskFilter] = useState<"all" | "live" | "succeeded" | "failed" | "gui">("all");
  const [taskQuery, setTaskQuery] = useState("");
  const [taskPage, setTaskPage] = useState(1);

  // Workspace state
  const [workMode, setWorkMode] = useState<"quick" | "program">("quick");
  const [cmdName, setCmdName] = useState("sys-snapshot");
  const [cmdShell, setCmdShell] = useState(QUICK_PRESETS[0]!.shell);
  const [cmdMem, setCmdMem] = useState(128);
  const [cmdTimeout, setCmdTimeout] = useState(30);
  const [cmdBusy, setCmdBusy] = useState(false);
  const [selectedProgram, setSelectedProgram] = useState("programs/echo.json");
  const [selectedInputFile, setSelectedInputFile] = useState("");
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Governance forms
  const [qConcurrent, setQConcurrent] = useState("");
  const [qCpu, setQCpu] = useState("");
  const [qGpu, setQGpu] = useState("");
  const [qStorage, setQStorage] = useState("");
  const [newUserModal, setNewUserModal] = useState(false);
  const [newUserName, setNewUserName] = useState("");
  const [newUserPass, setNewUserPass] = useState("");
  const [newUserRole, setNewUserRole] = useState<"read" | "submit" | "ops">("submit");
  const [backupBusy, setBackupBusy] = useState(false);
  const [verifyingBackup, setVerifyingBackup] = useState<string | null>(null);

  // Audit filter
  const [auditQuery, setAuditQuery] = useState("");

  // Neo chat
  const [neoMessages, setNeoMessages] = useState<{ role: "user" | "assistant"; text: string; meta?: string }[]>([
    { role: "assistant", text: "你好，我是 Matrix-OS 值班 Neo。你可以直接询问集群状态、任务排查、存储容量或发起任务。", meta: "Neo" },
  ]);
  const [neoInput, setNeoInput] = useState("");
  const [neoBusy, setNeoBusy] = useState(false);

  const showToast = useCallback((msg: string, kind: "ok" | "bad" | "" = "") => {
    setToast({ msg, kind });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(t);
  }, [toast]);

  const loadCore = useCallback(async () => {
    const [stRes, tkRes, wkRes, alRes] = await Promise.allSettled([
      apiFetch<StatusData>("/api/status"),
      apiFetch<{ jobs: TaskView[] }>("/api/tasks"),
      apiFetch<WorkersResponse>("/api/workers"),
      apiFetch<{ alert: ShipAlertState }>("/api/alert-level"),
    ]);
    if (stRes.status === "fulfilled") setStatus(stRes.value);
    if (tkRes.status === "fulfilled") setTasks(tkRes.value.jobs ?? []);
    if (wkRes.status === "fulfilled") setWorkersData(wkRes.value);
    if (alRes.status === "fulfilled") setShipAlert(alRes.value.alert);
  }, []);

  const loadWorkspace = useCallback(async () => {
    const [pRes, fRes] = await Promise.allSettled([
      apiFetch<{ programs: ProgramInfo[] }>("/api/programs"),
      apiFetch<{ files: StoredFile[] }>("/api/files/list?bucket=files"),
    ]);
    if (pRes.status === "fulfilled") setPrograms(pRes.value.programs ?? []);
    if (fRes.status === "fulfilled") setFiles(fRes.value.files ?? []);
  }, []);

  const loadCluster = useCallback(async () => {
    const [wkRes, scRes, pfRes] = await Promise.allSettled([
      apiFetch<WorkersResponse>("/api/workers"),
      apiFetch<{ specs: ScaleSpec[] }>("/api/scale"),
      apiFetch<PreflightReport>("/api/preflight"),
    ]);
    if (wkRes.status === "fulfilled") setWorkersData(wkRes.value);
    if (scRes.status === "fulfilled") setScaleSpecs(scRes.value.specs ?? []);
    if (pfRes.status === "fulfilled") setPreflight(pfRes.value);
  }, []);

  const loadGovernance = useCallback(async () => {
    const [qRes, uRes, bRes] = await Promise.allSettled([
      apiFetch<QuotaResponse>("/api/quota"),
      apiFetch<UsersResponse>("/api/admin/users"),
      apiFetch<{ backups: BackupItem[] }>("/api/backups"),
    ]);
    if (qRes.status === "fulfilled") {
      setQuota(qRes.value);
      const q = qRes.value.quota;
      setQConcurrent(q?.concurrent != null ? String(q.concurrent) : "");
      setQCpu(q?.cpuHours != null ? String(q.cpuHours) : "");
      setQGpu(q?.gpuHours != null ? String(q.gpuHours) : "");
      setQStorage(q?.storageMiB != null ? String(q.storageMiB) : "");
    }
    if (uRes.status === "fulfilled") setUsersData(uRes.value);
    if (bRes.status === "fulfilled") setBackups(bRes.value.backups ?? []);
  }, []);

  const loadSchedules = useCallback(async () => {
    try {
      const res = await apiFetch<{ crons: CronJobItem[] }>("/api/cron");
      setCrons(res.crons ?? []);
    } catch {
      setCrons([]);
    }
  }, []);

  const loadAudit = useCallback(async () => {
    try {
      const res = await apiFetch<{ entries: AuditEntry[] }>("/api/audit?limit=100");
      setAuditEntries(res.entries ?? []);
    } catch {
      setAuditEntries([]);
    }
  }, []);

  const refreshAll = useCallback(async (quiet = false) => {
    if (!quiet) setRefreshing(true);
    try {
      const jobs: Promise<unknown>[] = [loadCore()];
      if (nav === "workspace") jobs.push(loadWorkspace());
      if (nav === "schedules") jobs.push(loadSchedules());
      if (nav === "cluster") jobs.push(loadCluster());
      if (nav === "governance") jobs.push(loadGovernance());
      if (nav === "audit") jobs.push(loadAudit());
      await Promise.all(jobs);
      if (!quiet) showToast("状态已刷新", "ok");
    } finally {
      if (!quiet) setRefreshing(false);
    }
  }, [nav, loadCore, loadWorkspace, loadSchedules, loadCluster, loadGovernance, loadAudit, showToast]);

  useEffect(() => {
    setActiveNs(getActiveNamespace());
    void apiFetch<MeInfo>("/api/me")
      .then((info) => {
        setMe(info);
        setActiveNs(info.namespace);
        void loadCore();
      })
      .catch(() => {});
  }, [loadCore]);

  useEffect(() => {
    if (!me) return;
    if (nav === "workspace") void loadWorkspace();
    else if (nav === "schedules") void loadSchedules();
    else if (nav === "cluster") void loadCluster();
    else if (nav === "governance") void loadGovernance();
    else if (nav === "audit") void loadAudit();
  }, [nav, me, loadWorkspace, loadSchedules, loadCluster, loadGovernance, loadAudit]);

  useEffect(() => {
    if (!me) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void loadCore();
    }, 8000);
    return () => clearInterval(t);
  }, [me, loadCore]);

  const filteredTasks = useMemo(() => {
    const q = taskQuery.trim().toLowerCase();
    return tasks.filter((t) => {
      const st = t.state || t.status || "";
      const isGui = t.id.startsWith("gui_") || Boolean(t.ui?.kind);
      if (taskFilter === "live" && !["running", "queued", "scheduled", "submitted", "verifying"].includes(st)) return false;
      if (taskFilter === "succeeded" && !(st === "succeeded" && t.verified)) return false;
      if (taskFilter === "failed" && !["failed", "rejected"].includes(st)) return false;
      if (taskFilter === "gui" && !isGui) return false;
      if (!q) return true;
      return `${t.id} ${t.program ?? ""} ${t.node ?? ""} ${st}`.toLowerCase().includes(q);
    });
  }, [tasks, taskFilter, taskQuery]);

  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(filteredTasks.length / pageSize));
  const pagedTasks = filteredTasks.slice((taskPage - 1) * pageSize, taskPage * pageSize);

  const filteredAudit = useMemo(() => {
    const q = auditQuery.trim().toLowerCase();
    if (!q) return auditEntries;
    return auditEntries.filter((e) => `${e.action ?? ""} ${e.target ?? ""} ${e.actor ?? ""} ${e.error ?? ""}`.toLowerCase().includes(q));
  }, [auditEntries, auditQuery]);

  const liveTaskCount = useMemo(
    () => tasks.filter((t) => ["running", "queued", "scheduled", "submitted", "verifying"].includes(t.state || t.status || "")).length,
    [tasks],
  );

  const handleRerun = async (id: string) => {
    try {
      const res = await apiFetch<{ job?: { id?: string } }>(`/api/tasks/${encodeURIComponent(id)}/rerun`, { method: "POST" });
      showToast(res.job?.id ? `已重跑：${res.job.id}` : "已提交重跑", "ok");
      await loadCore();
      if (res.job?.id) setSelectedTaskId(res.job.id);
    } catch (e) {
      showToast(e instanceof Error ? e.message : "重跑失败", "bad");
    }
  };

  const handleDeleteTask = (id: string) => {
    setConfirmModal({
      title: "删除任务",
      body: `确认取消并删除任务 ${id}？队列记录与任务账将被移除。`,
      danger: true,
      confirmLabel: "确认删除",
      onConfirm: async () => {
        await apiFetch(`/api/tasks/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (selectedTaskId === id) setSelectedTaskId(null);
        showToast(`已删除 ${id}`, "ok");
        await loadCore();
      },
    });
  };

  const handleQuickRun = async (ev: FormEvent) => {
    ev.preventDefault();
    if (!cmdShell.trim()) {
      showToast("请输入要执行的命令", "bad");
      return;
    }
    setCmdBusy(true);
    try {
      const res = await apiFetch<{ job?: { id?: string } }>("/api/run-command", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: cmdName, shell: cmdShell, memoryMaxMb: cmdMem, timeoutSec: cmdTimeout }),
      });
      showToast(res.job?.id ? `任务已派发：${res.job.id}` : "已派发", "ok");
      await loadCore();
      if (res.job?.id) setSelectedTaskId(res.job.id);
    } catch (e) {
      showToast(e instanceof Error ? e.message : "执行失败", "bad");
    } finally {
      setCmdBusy(false);
    }
  };

  const handleProgramSubmit = async () => {
    setCmdBusy(true);
    try {
      const payload: Record<string, unknown> = { program: selectedProgram };
      if (selectedInputFile) {
        const slash = selectedInputFile.indexOf("/");
        const bucket = selectedInputFile.slice(0, slash);
        const key = selectedInputFile.slice(slash + 1);
        payload.inputs = [{ bucket, key }];
        if (selectedProgram.includes("copy-file")) {
          payload.files = [{ bucket, key: `out-${key}` }];
        }
      }
      const res = await apiFetch<{ job?: { id?: string } }>("/api/submit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      showToast(res.job?.id ? `已提交程序：${res.job.id}` : "已提交", "ok");
      await loadCore();
      if (res.job?.id) setSelectedTaskId(res.job.id);
    } catch (e) {
      showToast(e instanceof Error ? e.message : "提交失败", "bad");
    } finally {
      setCmdBusy(false);
    }
  };

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList?.length) return;
    setUploading(true);
    try {
      let lastKey = "";
      for (const file of Array.from(fileList)) {
        const form = new FormData();
        form.append("file", file, file.name);
        const res = await apiFetch<{ bucket: string; key: string }>("/api/files", { method: "POST", body: form });
        lastKey = `${res.bucket}/${res.key}`;
      }
      if (lastKey) setSelectedInputFile(lastKey);
      showToast(`已上传 ${fileList.length} 个文件到分布式 FS`, "ok");
      await loadWorkspace();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "上传失败", "bad");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleDeleteFile = (f: StoredFile) => {
    setConfirmModal({
      title: "删除分布式文件",
      body: `确认从分布式 FS 永久删除 ${f.bucket}/${f.key}（${fmtBytes(f.bytes)}）？`,
      danger: true,
      confirmLabel: "删除文件",
      onConfirm: async () => {
        await apiFetch(`/api/files?bucket=${encodeURIComponent(f.bucket)}&key=${encodeURIComponent(f.key)}`, { method: "DELETE" });
        showToast(`已删除 ${f.key}`, "ok");
        await loadWorkspace();
      },
    });
  };

  const handleDrainToggle = (workerId: string, currentlyDraining: boolean) => {
    const drain = !currentlyDraining;
    setConfirmModal({
      title: drain ? `排空节点 ${workerId}` : `恢复节点 ${workerId}`,
      body: drain
        ? `排空后 ${workerId} 将停止领取新任务，正在运行的任务会平滑执行完成。`
        : `恢复后 ${workerId} 将立即重新参与集群调度接单。`,
      danger: drain,
      confirmLabel: drain ? "确认排空" : "确认恢复",
      onConfirm: async () => {
        await apiFetch(`/api/workers/${encodeURIComponent(workerId)}/drain`, { method: drain ? "POST" : "DELETE" });
        showToast(drain ? `已排空 ${workerId}` : `已恢复 ${workerId}`, "ok");
        await loadCluster();
      },
    });
  };

  const handleSaveQuota = async (ev: FormEvent) => {
    ev.preventDefault();
    const parse = (s: string) => (s.trim() === "" ? undefined : Number(s));
    try {
      await apiFetch("/api/quota", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          concurrent: parse(qConcurrent),
          cpuHours: parse(qCpu),
          gpuHours: parse(qGpu),
          storageMiB: parse(qStorage),
        }),
      });
      showToast("命名空间配额已更新", "ok");
      await loadGovernance();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "保存配额失败", "bad");
    }
  };

  const handleCreateUser = async (ev: FormEvent) => {
    ev.preventDefault();
    try {
      await apiFetch("/api/admin/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: newUserName.trim(), password: newUserPass, role: newUserRole }),
      });
      setNewUserModal(false);
      setNewUserName("");
      setNewUserPass("");
      showToast("账号已创建 / 更新", "ok");
      await loadGovernance();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "创建失败", "bad");
    }
  };

  const handleRoleChange = async (subject: string, role: string) => {
    try {
      await apiFetch("/api/admin/grants", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ subject, role }),
      });
      showToast(`已更新 ${subject} 角色`, "ok");
      await loadGovernance();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "更新角色失败", "bad");
      await loadGovernance();
    }
  };

  const handleSwitchNamespace = async (nextNs: string) => {
    setActiveNamespace(nextNs);
    setActiveNs(nextNs);
    try {
      const info = await apiFetch<MeInfo>("/api/me");
      setMe(info);
      await refreshAll(true);
      showToast(`已切换命名空间：${nextNs}`, "ok");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "切换命名空间失败", "bad");
    }
  };

  const handleCreateCron = async (ev: FormEvent) => {
    ev.preventDefault();
    if (!cronShell.trim()) {
      showToast("请输入定时执行的 Shell 命令", "bad");
      return;
    }
    setCronBusy(true);
    try {
      await apiFetch("/api/cron", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(cronId.trim() ? { id: cronId.trim() } : {}),
          intervalSec: cronMode === "interval" ? cronInterval : 60,
          dailyAt: cronMode === "daily" ? cronDailyAt : null,
          weekdays: cronWeekdays,
          shell: cronShell.trim(),
        }),
      });
      setCronId("");
      showToast("定时任务已创建", "ok");
      await loadSchedules();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "创建失败", "bad");
    } finally {
      setCronBusy(false);
    }
  };

  const handleDeleteCron = (id: string) => {
    setConfirmModal({
      title: `删除定时任务 ${id}`,
      body: `确认移除定时调度 ${id}？后续将不再按计划自动派发任务。`,
      danger: true,
      confirmLabel: "删除定时任务",
      onConfirm: async () => {
        await apiFetch(`/api/cron/${encodeURIComponent(id)}`, { method: "DELETE" });
        showToast(`已删除定时任务 ${id}`, "ok");
        await loadSchedules();
      },
    });
  };

  const handleRevokeUser = (name: string) => {
    setConfirmModal({
      title: `强制下线 ${name}`,
      body: `递增 ${name} 的会话版本号（tokenVersion），该账号在所有设备上已签发的 Cookie 将立刻失效。`,
      danger: true,
      confirmLabel: "立即踢下线",
      onConfirm: async () => {
        await apiFetch(`/api/admin/users/${encodeURIComponent(name)}/revoke`, { method: "POST" });
        showToast(`已强制下线 ${name}`, "ok");
      },
    });
  };

  const handleDeleteUser = (name: string) => {
    setConfirmModal({
      title: `删除账号 ${name}`,
      body: `确认删除登录账号 ${name} 并撤销其全部命名空间权限？`,
      danger: true,
      confirmLabel: "删除账号",
      onConfirm: async () => {
        await apiFetch(`/api/admin/users/${encodeURIComponent(name)}`, { method: "DELETE" });
        showToast(`已删除账号 ${name}`, "ok");
        await loadGovernance();
      },
    });
  };

  const handleBackupNow = async () => {
    setBackupBusy(true);
    try {
      const res = await apiFetch<{ name: string; objectsCount: number }>("/api/backups", { method: "POST" });
      showToast(`备份完成：${res.name}（${res.objectsCount} 个对象）`, "ok");
      await loadGovernance();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "备份失败", "bad");
    } finally {
      setBackupBusy(false);
    }
  };

  const handleVerifyBackup = async (name: string) => {
    setVerifyingBackup(name);
    try {
      const res = await apiFetch<{ verifiedFiles: number; objectsCount: number }>(`/api/backups/${encodeURIComponent(name)}/verify`, {
        method: "POST",
      });
      showToast(`SHA-256 校验通过：${res.verifiedFiles} 个文件完好无损`, "ok");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "校验失败", "bad");
    } finally {
      setVerifyingBackup(null);
    }
  };

  const handlePasswordChange = async (ev: FormEvent) => {
    ev.preventDefault();
    setPwdBusy(true);
    try {
      await apiFetch("/api/me/password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ oldPassword: pwdOld, newPassword: pwdNew }),
      });
      setPwdModalOpen(false);
      setPwdOld("");
      setPwdNew("");
      showToast("密码已修改", "ok");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "修改失败", "bad");
    } finally {
      setPwdBusy(false);
    }
  };

  const handleLogout = async () => {
    await fetch("/api/logout", { method: "POST", credentials: "include" }).catch(() => {});
    window.location.replace("/login");
  };

  const handleNeoSend = async (ev: FormEvent) => {
    ev.preventDefault();
    const msg = neoInput.trim();
    if (!msg || neoBusy) return;
    setNeoMessages((prev) => [...prev, { role: "user", text: msg }]);
    setNeoInput("");
    setNeoBusy(true);
    try {
      const res = await apiFetch<{ reply?: string; tools?: string[] }>("/api/neo/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: msg, session: "cockpit" }),
      });
      setNeoMessages((prev) => [
        ...prev,
        { role: "assistant", text: res.reply || "（无回复）", meta: res.tools?.length ? `工具：${res.tools.join(", ")}` : "Neo" },
      ]);
    } catch (e) {
      setNeoMessages((prev) => [...prev, { role: "assistant", text: e instanceof Error ? e.message : "请求失败", meta: "错误" }]);
    } finally {
      setNeoBusy(false);
    }
  };

  const sectionMeta: Record<NavSection, { title: string; subtitle: string }> = {
    overview: { title: "集群总览", subtitle: "实时四分部健康、任务分布与主机资源遥测" },
    tasks: { title: "任务中心", subtitle: "分布式作业全生命周期追踪、重跑与实时日志" },
    workspace: { title: "作业与文件", subtitle: "快速执行隔离命令、提交程序清单与 S3DFS 文件管理" },
    schedules: { title: "定时调度", subtitle: "分布式 Cron 周期与每日 UTC 定时任务管理" },
    models: { title: "模型服务", subtitle: "在线部署 MLX/vLLM/GGUF 模型并对外提供 OpenAI 兼容 API 与密钥管控" },
    services: { title: "服务与警戒", subtitle: "长驻业务服务跨区自愈、全舰警戒联动抢占与硬实时双人审批" },
    cluster: { title: "节点与工人", subtitle: "在线工人状态、排空调度、容量水位与 14 项生产门禁" },
    governance: { title: "治理与灾备", subtitle: "命名空间配额、RBAC 账号权限、强制下线与 SHA-256 灾备快照" },
    audit: { title: "安全审计", subtitle: "认证、授权、调度与运维动作完整可追溯流" },
    neo: { title: "Neo AI 助手", subtitle: "自然语言巡检、排障与任务编排" },
  };

  const allReady = Boolean(status && status.ready === status.planeCount);
  const hostMem = workersData?.host?.memUsedPct;
  const hostDisk = workersData?.host?.diskFreePct;
  const tlsDays = workersData?.host?.tlsDaysLeft;

  const chooseNav = (next: NavSection) => {
    setNav(next);
    setSidebarOpen(false);
  };

  return (
    <div className="mos-shell">
      <aside className={`mos-sidebar ${sidebarOpen ? "open" : ""}`}>
        <Link href="/" className="mos-brand">
          <span className="mos-brand-mark">M</span>
          <div>
            <div className="mos-brand-name">Matrix-OS</div>
            <div className="mos-brand-sub">Distributed Cloud OS</div>
          </div>
        </Link>

        <div className="mos-nav-group">
          <div className="mos-nav-label">核心工作台</div>
          <button type="button" className={`mos-nav-item ${nav === "overview" ? "active" : ""}`} onClick={() => chooseNav("overview")}>
            <span className="mos-nav-left"><span className="mos-nav-ico">◈</span><span>总览</span></span>
            {status ? <span className="mos-nav-badge">{status.ready}/{status.planeCount}</span> : null}
          </button>
          <button type="button" className={`mos-nav-item ${nav === "tasks" ? "active" : ""}`} onClick={() => chooseNav("tasks")}>
            <span className="mos-nav-left"><span className="mos-nav-ico">☰</span><span>任务中心</span></span>
            <span className={`mos-nav-badge ${liveTaskCount > 0 ? "live" : ""}`}>{liveTaskCount > 0 ? `${liveTaskCount} 运行` : tasks.length}</span>
          </button>
          <button type="button" className={`mos-nav-item ${nav === "workspace" ? "active" : ""}`} onClick={() => chooseNav("workspace")}>
            <span className="mos-nav-left"><span className="mos-nav-ico">⚡</span><span>作业与文件</span></span>
          </button>
          <button type="button" className={`mos-nav-item ${nav === "schedules" ? "active" : ""}`} onClick={() => chooseNav("schedules")}>
            <span className="mos-nav-left"><span className="mos-nav-ico">⏱</span><span>定时调度</span></span>
            {crons.length > 0 ? <span className="mos-nav-badge">{crons.length}</span> : null}
          </button>
          <button type="button" className={`mos-nav-item ${nav === "models" ? "active" : ""}`} onClick={() => chooseNav("models")}>
            <span className="mos-nav-left"><span className="mos-nav-ico">🤖</span><span>模型服务</span></span>
          </button>
          <button type="button" className={`mos-nav-item ${nav === "services" ? "active" : ""}`} onClick={() => chooseNav("services")}>
            <span className="mos-nav-left"><span className="mos-nav-ico">🛰</span><span>服务与警戒</span></span>
            {shipAlert && shipAlert.level !== "normal" ? (
              <span className="mos-nav-badge live">{shipAlert.level === "red-alert" ? "RED" : "YLW"}</span>
            ) : null}
          </button>
          <button type="button" className={`mos-nav-item ${nav === "neo" ? "active" : ""}`} onClick={() => chooseNav("neo")}>
            <span className="mos-nav-left"><span className="mos-nav-ico">✦</span><span>Neo 助手</span></span>
          </button>
        </div>

        <div className="mos-nav-group">
          <div className="mos-nav-label">集群运维</div>
          <button type="button" className={`mos-nav-item ${nav === "cluster" ? "active" : ""}`} onClick={() => chooseNav("cluster")}>
            <span className="mos-nav-left"><span className="mos-nav-ico">⬢</span><span>节点与工人</span></span>
            {workersData ? <span className="mos-nav-badge">{workersData.summary.online}/{workersData.summary.total}</span> : null}
          </button>
          <button type="button" className={`mos-nav-item ${nav === "governance" ? "active" : ""}`} onClick={() => chooseNav("governance")}>
            <span className="mos-nav-left"><span className="mos-nav-ico">⛨</span><span>治理与灾备</span></span>
          </button>
          <button type="button" className={`mos-nav-item ${nav === "audit" ? "active" : ""}`} onClick={() => chooseNav("audit")}>
            <span className="mos-nav-left"><span className="mos-nav-ico">◉</span><span>安全审计</span></span>
          </button>
          <Link href="/neo" className="mos-nav-item">
            <span className="mos-nav-left"><span className="mos-nav-ico">↗</span><span>独立 Neo 工作台</span></span>
          </Link>
        </div>

        <div className="mos-sidebar-foot">
          <div className="mos-pulse-row">
            <span className={`mos-dot ${allReady ? "" : "warn"}`} />
            <span>{allReady ? "集群运行正常" : "部分平面待恢复"}</span>
          </div>
          <div className="text-muted mono" style={{ fontSize: "0.72rem" }}>
            {status?.host || "—"} · up {fmtUptime(status?.uptimeSec)}
          </div>
          {tlsDays != null ? (
            <div className="text-muted" style={{ fontSize: "0.72rem" }}>
              mTLS 证书剩余 <strong className={tlsDays <= 10 ? "text-warn" : "text-ok"}>{tlsDays} 天</strong>
            </div>
          ) : null}
        </div>
      </aside>

      <div className="mos-main-col">
        <header className="mos-topbar">
          <div className="mos-topbar-left">
            <button type="button" className="btn btn-sm btn-ghost mos-menu-btn" onClick={() => setSidebarOpen((v) => !v)}>☰</button>
            <div>
              <h1 className="mos-page-title">{sectionMeta[nav].title}</h1>
            </div>
            {shipAlert ? (
              <button
                type="button"
                className={`pill ${shipAlert.level === "red-alert" ? "pill-bad" : shipAlert.level === "yellow" ? "pill-warn" : "pill-ok"}`}
                style={{ cursor: "pointer", border: "none" }}
                onClick={() => chooseNav("services")}
                title="点击管理全舰警戒状态与长驻服务"
              >
                {shipAlert.level === "red-alert" ? "🔴 RED ALERT" : shipAlert.level === "yellow" ? "🟡 YELLOW" : "🟢 NORMAL"}
              </button>
            ) : null}
            {(me?.namespaces?.length ?? 0) > 1 ? (
              <select
                className="select mono"
                style={{ width: "auto", height: 28, padding: "0.1rem 0.55rem", fontSize: "0.75rem", color: "var(--accent)", borderColor: "var(--accent-border)" }}
                value={activeNs || me?.namespace || "mos"}
                onChange={(e) => void handleSwitchNamespace(e.target.value)}
                title="切换当前命名空间"
              >
                {(me?.namespaces ?? []).map((ns) => <option key={ns} value={ns}>{ns}</option>)}
              </select>
            ) : (
              <span className="mos-ns-pill">{me?.namespace || status?.namespace || "mos"}</span>
            )}
          </div>
          <div className="mos-topbar-right">
            <button type="button" className="btn btn-sm btn-ghost" disabled={refreshing} onClick={() => void refreshAll(false)}>
              {refreshing ? "刷新中…" : "↻ 刷新"}
            </button>
            {me ? (
              <>
                <button type="button" className="mos-user-pill" title="修改密码" onClick={() => setPwdModalOpen(true)}>
                  <span className="mos-avatar">{me.name.slice(0, 1)}</span>
                  <span>{me.name}</span>
                  {me.role ? <span className="text-muted">· {ROLE_LABELS[me.role] || me.role}</span> : null}
                </button>
                {me.loginRequired ? (
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => void handleLogout()}>退出</button>
                ) : null}
              </>
            ) : null}
          </div>
        </header>

        <main className="mos-content">
          <div className="mos-container">
            {/* OVERVIEW */}
            {nav === "overview" ? (
              <>
                <div className="kpi-row">
                  <div className="kpi-card" onClick={() => chooseNav("cluster")}>
                    <span className="kpi-label">四分部平面</span>
                    <span className={`kpi-value ${allReady ? "text-ok" : "text-warn"}`}>{status ? `${status.ready} / ${status.planeCount}` : "—"}</span>
                    <span className="kpi-foot">{status?.lead || "加载中…"}</span>
                  </div>
                  <div className="kpi-card" onClick={() => chooseNav("cluster")}>
                    <span className="kpi-label">在线工人节点</span>
                    <span className="kpi-value text-accent">{workersData ? `${workersData.summary.online} / ${workersData.summary.total}` : (status?.runtime?.alive ?? "—")}</span>
                    <span className="kpi-foot">满载 {workersData?.summary.busy ?? 0} · 排空 {workersData?.summary.draining ?? 0}</span>
                  </div>
                  <div className="kpi-card" onClick={() => { setTaskFilter("live"); chooseNav("tasks"); }}>
                    <span className="kpi-label">运行 / 排队任务</span>
                    <span className="kpi-value">{(status?.runtime?.running ?? 0)} / {(status?.runtime?.queued ?? 0)}</span>
                    <span className="kpi-foot">累计成功 {status?.tasks?.succeeded ?? 0} · 失败 {status?.tasks?.failed ?? 0}</span>
                  </div>
                  <div className="kpi-card" onClick={() => chooseNav("workspace")}>
                    <span className="kpi-label">分布式存储</span>
                    <span className={`kpi-value ${status?.storage?.files?.ok ? "text-ok" : "text-bad"}`}>
                      {status?.storage?.files?.ok ? `${status.storage.files.dataReplicas} 副本` : "异常"}
                    </span>
                    <span className="kpi-foot">存活块 {status?.storage?.files?.liveBlocks ?? 0} · 丢失 {status?.storage?.files?.lost ?? 0}</span>
                  </div>
                </div>

                <div className="grid-2">
                  <div className="card">
                    <div className="card-head">
                      <h2 className="card-title">四分部实时响应</h2>
                      <span className="card-sub">端到端 mTLS 探活</span>
                    </div>
                    <div style={{ display: "grid", gap: "0.75rem" }}>
                      {(status?.planes ?? []).map((p) => {
                        const pct = Math.min(100, Math.max(6, Math.round(((p.ms ?? 10) / 150) * 100)));
                        return (
                          <div key={p.title} style={{ display: "grid", gap: "0.3rem" }}>
                            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.82rem" }}>
                              <span>{p.title}</span>
                              <span style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
                                <span className="mono text-muted">{p.ms != null ? `${p.ms} ms` : "—"}</span>
                                <span className={`pill ${p.ok ? "pill-ok" : "pill-bad"}`}>{p.ok ? "正常" : "异常"}</span>
                              </span>
                            </div>
                            <div className="bar-track"><div className={`bar-fill ${p.ok ? "" : "bad"}`} style={{ width: `${p.ok ? pct : 100}%` }} /></div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="card">
                    <div className="card-head">
                      <h2 className="card-title">任务状态分布与主机遥测</h2>
                      <span className="card-sub">Load {status?.load ? status.load["1m"].toFixed(2) : "—"}</span>
                    </div>
                    <DonutChart
                      segments={[
                        { label: "已完成", value: status?.tasks?.succeeded ?? 0, color: "#34d399" },
                        { label: "运行中", value: status?.tasks?.running ?? 0, color: "#38bdf8" },
                        { label: "排队", value: status?.tasks?.queued ?? 0, color: "#fbbf24" },
                        { label: "失败", value: (status?.tasks?.failed ?? 0) + (status?.tasks?.rejected ?? 0), color: "#fb7185" },
                      ]}
                    />
                    <div className="grid-2" style={{ marginTop: "0.95rem", gap: "0.65rem" }}>
                      <div>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.76rem", marginBottom: "0.25rem" }}>
                          <span className="text-muted">主机内存使用</span>
                          <span className="mono">{hostMem != null ? `${hostMem.toFixed(1)}%` : "—"}</span>
                        </div>
                        <div className="bar-track">
                          <div className={`bar-fill ${hostMem && hostMem >= 85 ? "warn" : ""}`} style={{ width: `${Math.min(100, hostMem ?? 0)}%` }} />
                        </div>
                      </div>
                      <div>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.76rem", marginBottom: "0.25rem" }}>
                          <span className="text-muted">磁盘剩余空间</span>
                          <span className="mono">{hostDisk != null ? `${hostDisk.toFixed(1)}%` : "—"}</span>
                        </div>
                        <div className="bar-track">
                          <div className={`bar-fill ${hostDisk != null && hostDisk <= 10 ? "bad" : ""}`} style={{ width: `${Math.min(100, hostDisk ?? 0)}%` }} />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="card">
                  <div className="card-head">
                    <div>
                      <h2 className="card-title">最近任务</h2>
                      <span className="card-sub">点击任意行打开右侧详情与实时日志抽屉</span>
                    </div>
                    <div style={{ display: "flex", gap: "0.5rem" }}>
                      <button type="button" className="btn btn-sm btn-primary" onClick={() => chooseNav("workspace")}>⚡ 快速执行命令</button>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => chooseNav("tasks")}>查看全部 →</button>
                    </div>
                  </div>
                  <div className="table-wrap">
                    <table className="mos-table">
                      <thead>
                        <tr><th>任务 ID</th><th>程序</th><th>状态</th><th>账货</th><th>耗时</th><th>节点</th></tr>
                      </thead>
                      <tbody>
                        {tasks.slice(0, 7).map((t) => {
                          const b = taskStatusBadge(t);
                          return (
                            <tr key={t.id} className="clickable" onClick={() => setSelectedTaskId(t.id)}>
                              <td className="mono">{t.id}</td>
                              <td>{t.program || "—"}</td>
                              <td><span className={`pill ${b.cls}`}>{b.text}</span></td>
                              <td className="text-muted">{t.cargo?.phrase || "—"}</td>
                              <td className="mono text-muted">{fmtDuration(t.durationMs)}</td>
                              <td className="mono text-muted">{t.node || "—"}</td>
                            </tr>
                          );
                        })}
                        {tasks.length === 0 ? <tr><td colSpan={6} className="text-muted">暂无任务记录</td></tr> : null}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            ) : null}

            {/* TASKS */}
            {nav === "tasks" ? (
              <div className="card">
                <div className="card-head" style={{ flexWrap: "wrap" }}>
                  <div className="seg-tabs">
                    {(["all", "live", "succeeded", "failed", "gui"] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        className={`seg-tab ${taskFilter === f ? "active" : ""}`}
                        onClick={() => { setTaskFilter(f); setTaskPage(1); }}
                      >
                        {{ all: "全部", live: "进行中", succeeded: "已完成", failed: "失败", gui: "GUI" }[f]}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
                    <input
                      className="input"
                      style={{ width: 220 }}
                      placeholder="搜索任务 ID / 程序 / 节点…"
                      value={taskQuery}
                      onChange={(e) => { setTaskQuery(e.target.value); setTaskPage(1); }}
                    />
                    <button type="button" className="btn btn-primary" onClick={() => chooseNav("workspace")}>+ 新建作业</button>
                  </div>
                </div>
                <div className="table-wrap">
                  <table className="mos-table">
                    <thead>
                      <tr><th>任务 ID</th><th>程序</th><th>状态</th><th>账货</th><th>耗时</th><th>节点</th><th>操作</th></tr>
                    </thead>
                    <tbody>
                      {pagedTasks.map((t) => {
                        const b = taskStatusBadge(t);
                        return (
                          <tr key={t.id} className="clickable" onClick={() => setSelectedTaskId(t.id)}>
                            <td className="mono">{t.id}</td>
                            <td>{t.program || "—"}</td>
                            <td><span className={`pill ${b.cls}`}>{b.text}</span></td>
                            <td className="text-muted">{t.cargo?.phrase || "—"}</td>
                            <td className="mono text-muted">{fmtDuration(t.durationMs)}</td>
                            <td className="mono text-muted">{t.node || "—"}</td>
                            <td onClick={(e) => e.stopPropagation()}>
                              <div style={{ display: "flex", gap: "0.35rem" }}>
                                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSelectedTaskId(t.id)}>详情</button>
                                {t.canRerun ? <button type="button" className="btn btn-sm" onClick={() => void handleRerun(t.id)}>重跑</button> : null}
                                <button type="button" className="btn btn-sm btn-danger" onClick={() => handleDeleteTask(t.id)}>删</button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                      {pagedTasks.length === 0 ? <tr><td colSpan={7} className="text-muted">没有匹配的任务</td></tr> : null}
                    </tbody>
                  </table>
                </div>
                {totalPages > 1 ? (
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "0.85rem", fontSize: "0.8rem" }}>
                    <span className="text-muted">共 {filteredTasks.length} 条任务</span>
                    <div style={{ display: "flex", gap: "0.45rem", alignItems: "center" }}>
                      <button type="button" className="btn btn-sm" disabled={taskPage <= 1} onClick={() => setTaskPage((p) => p - 1)}>上一页</button>
                      <span className="mono">{taskPage} / {totalPages}</span>
                      <button type="button" className="btn btn-sm" disabled={taskPage >= totalPages} onClick={() => setTaskPage((p) => p + 1)}>下一页</button>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* WORKSPACE: QUICK RUN + PROGRAMS + S3DFS FILE BROWSER */}
            {nav === "workspace" ? (
              <div className="grid-2">
                <div className="card">
                  <div className="card-head">
                    <h2 className="card-title">作业发起器</h2>
                    <div className="seg-tabs">
                      <button type="button" className={`seg-tab ${workMode === "quick" ? "active" : ""}`} onClick={() => setWorkMode("quick")}>快速命令</button>
                      <button type="button" className={`seg-tab ${workMode === "program" ? "active" : ""}`} onClick={() => setWorkMode("program")}>程序清单 ({programs.length})</button>
                    </div>
                  </div>

                  {workMode === "quick" ? (
                    <form onSubmit={handleQuickRun} style={{ display: "grid", gap: "0.85rem" }}>
                      <div>
                        <div className="card-sub" style={{ marginBottom: "0.4rem" }}>一键模板（自动经 cgroup v2 隔离执行）</div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem" }}>
                          {QUICK_PRESETS.map((p) => (
                            <button
                              key={p.name}
                              type="button"
                              className="btn btn-sm btn-ghost"
                              onClick={() => { setCmdName(p.name); setCmdShell(p.shell); setCmdMem(p.mem); setCmdTimeout(p.timeout); }}
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <label className="field">
                        <span className="field-label">Shell 命令</span>
                        <textarea className="textarea" value={cmdShell} onChange={(e) => setCmdShell(e.target.value)} placeholder="输入在集群 Linux 工人上执行的命令…" />
                      </label>
                      <div className="grid-3">
                        <label className="field">
                          <span className="field-label">任务名称</span>
                          <input className="input" value={cmdName} onChange={(e) => setCmdName(e.target.value)} />
                        </label>
                        <label className="field">
                          <span className="field-label">内存硬限 (MiB)</span>
                          <input className="input mono" type="number" min={32} max={16384} value={cmdMem} onChange={(e) => setCmdMem(Number(e.target.value) || 128)} />
                        </label>
                        <label className="field">
                          <span className="field-label">超时 (秒)</span>
                          <input className="input mono" type="number" min={5} max={3600} value={cmdTimeout} onChange={(e) => setCmdTimeout(Number(e.target.value) || 30)} />
                        </label>
                      </div>
                      <button type="submit" className="btn btn-primary" disabled={cmdBusy}>
                        {cmdBusy ? "派发中…" : "⚡ 立即在集群执行"}
                      </button>
                    </form>
                  ) : (
                    <div style={{ display: "grid", gap: "0.85rem" }}>
                      <div className="prog-grid">
                        {programs.map((p) => (
                          <button
                            key={p.path}
                            type="button"
                            className={`prog-card ${selectedProgram === p.path ? "selected" : ""}`}
                            onClick={() => setSelectedProgram(p.path)}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.3rem" }}>
                              <strong className="mono" style={{ fontSize: "0.82rem" }}>{p.name}</strong>
                              <span className={`pill ${p.gui ? "pill-live" : "pill-dim"}`}>{p.gui ? "GUI" : "批任务"}</span>
                            </div>
                            <span className="card-sub" style={{ fontSize: "0.73rem" }}>{p.description || p.path}</span>
                          </button>
                        ))}
                      </div>
                      <label className="field">
                        <span className="field-label">绑定分布式输入文件（可选）</span>
                        <select className="select" value={selectedInputFile} onChange={(e) => setSelectedInputFile(e.target.value)}>
                          <option value="">不附带输入文件</option>
                          {files.map((f) => (
                            <option key={`${f.bucket}/${f.key}`} value={`${f.bucket}/${f.key}`}>
                              {f.bucket}/{f.key} ({fmtBytes(f.bytes)})
                            </option>
                          ))}
                        </select>
                      </label>
                      <button type="button" className="btn btn-primary" disabled={cmdBusy} onClick={() => void handleProgramSubmit()}>
                        {cmdBusy ? "提交中…" : "提交程序到集群"}
                      </button>
                    </div>
                  )}
                </div>

                <div className="card">
                  <div className="card-head">
                    <div>
                      <h2 className="card-title">分布式文件浏览器 (S3DFS)</h2>
                      <span className="card-sub">持久存储于三节点副本存储，共 {files.length} 个对象</span>
                    </div>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => void loadWorkspace()}>刷新</button>
                  </div>

                  <div
                    className={`dropzone ${dragOver ? "drag" : ""}`}
                    onClick={() => fileInputRef.current?.click()}
                    onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={(e) => { e.preventDefault(); setDragOver(false); void handleUploadFiles(e.dataTransfer.files); }}
                  >
                    <input ref={fileInputRef} type="file" multiple hidden onChange={(e) => void handleUploadFiles(e.target.files)} />
                    <div style={{ fontWeight: 600, fontSize: "0.86rem" }}>
                      {uploading ? "正在上传到分布式 FS…" : "点击或拖拽文件到此处上传"}
                    </div>
                    <div className="card-sub" style={{ marginTop: "0.2rem" }}>自动落盘三副本，可直接作为 copy-file 等任务输入</div>
                  </div>

                  <div className="table-wrap" style={{ marginTop: "0.85rem", maxHeight: "46vh" }}>
                    <table className="mos-table">
                      <thead>
                        <tr><th>对象键</th><th>大小</th><th>操作</th></tr>
                      </thead>
                      <tbody>
                        {files.map((f) => (
                          <tr key={`${f.bucket}/${f.key}`}>
                            <td className="mono" style={{ maxWidth: 240, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.key}</td>
                            <td className="mono text-muted">{fmtBytes(f.bytes)}</td>
                            <td>
                              <div style={{ display: "flex", gap: "0.35rem" }}>
                                <a className="btn btn-sm btn-ghost" href={`/api/files/raw?bucket=${encodeURIComponent(f.bucket)}&key=${encodeURIComponent(f.key)}`} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "none" }}>下载</a>
                                <button type="button" className="btn btn-sm" onClick={() => { setSelectedInputFile(`${f.bucket}/${f.key}`); setWorkMode("program"); showToast(`已选为输入：${f.key}`, "ok"); }}>设为输入</button>
                                <button type="button" className="btn btn-sm btn-danger" onClick={() => handleDeleteFile(f)}>删</button>
                              </div>
                            </td>
                          </tr>
                        ))}
                        {files.length === 0 ? <tr><td colSpan={3} className="text-muted">桶 files 暂无对象</td></tr> : null}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            ) : null}

            {/* SCHEDULES (CRON) */}
            {nav === "schedules" ? (
              <div className="grid-2">
                <div className="card">
                  <div className="card-head">
                    <div>
                      <h2 className="card-title">新建分布式定时任务</h2>
                      <span className="card-sub">由集群多节点协同触发，按幂等槽位防重复执行</span>
                    </div>
                  </div>
                  <form onSubmit={handleCreateCron} style={{ display: "grid", gap: "0.85rem" }}>
                    <label className="field">
                      <span className="field-label">定时任务 ID（可选）</span>
                      <input className="input mono" value={cronId} onChange={(e) => setCronId(e.target.value)} placeholder="例如 nightly-health-check" />
                    </label>
                    <div className="seg-tabs">
                      <button type="button" className={`seg-tab ${cronMode === "interval" ? "active" : ""}`} onClick={() => setCronMode("interval")}>固定周期 (秒)</button>
                      <button type="button" className={`seg-tab ${cronMode === "daily" ? "active" : ""}`} onClick={() => setCronMode("daily")}>每日定时 (UTC)</button>
                    </div>
                    {cronMode === "interval" ? (
                      <label className="field">
                        <span className="field-label">执行间隔（秒，1 – 86400）</span>
                        <input className="input mono" type="number" min={10} max={86400} value={cronInterval} onChange={(e) => setCronInterval(Number(e.target.value) || 60)} />
                      </label>
                    ) : (
                      <label className="field">
                        <span className="field-label">每日触发时间（UTC HH:MM）</span>
                        <input className="input mono" value={cronDailyAt} onChange={(e) => setCronDailyAt(e.target.value)} placeholder="02:00" />
                      </label>
                    )}
                    <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", fontSize: "0.82rem", color: "var(--text-2)" }}>
                      <input type="checkbox" checked={cronWeekdays} onChange={(e) => setCronWeekdays(e.target.checked)} />
                      <span>仅工作日运行（跳过 UTC 周六/周日）</span>
                    </label>
                    <label className="field">
                      <span className="field-label">执行命令 (Shell)</span>
                      <textarea className="textarea" value={cronShell} onChange={(e) => setCronShell(e.target.value)} />
                    </label>
                    <button type="submit" className="btn btn-primary" disabled={cronBusy}>
                      {cronBusy ? "创建中…" : "⏱ 保存定时任务"}
                    </button>
                  </form>
                </div>

                <div className="card">
                  <div className="card-head">
                    <div>
                      <h2 className="card-title">生效中的定时任务</h2>
                      <span className="card-sub">共 {crons.length} 条规则</span>
                    </div>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => void loadSchedules()}>刷新</button>
                  </div>
                  <div className="table-wrap">
                    <table className="mos-table">
                      <thead>
                        <tr><th>ID</th><th>计划</th><th>命令 / 程序</th><th>上次触发</th><th>操作</th></tr>
                      </thead>
                      <tbody>
                        {crons.map((c) => (
                          <tr key={c.id}>
                            <td className="mono" style={{ fontWeight: 600 }}>{c.id}</td>
                            <td className="mono">
                              {c.dailyAt ? `每日 ${c.dailyAt} UTC` : `每 ${c.intervalSec}s`}
                              {c.weekdays ? " · 工作日" : ""}
                            </td>
                            <td className="mono text-muted" style={{ maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {c.shell || c.program || c.command?.join(" ") || "—"}
                            </td>
                            <td className="mono text-muted">{c.lastRunAt ? fmtTime(new Date(c.lastRunAt).toISOString()) : "尚未运行"}</td>
                            <td>
                              <button type="button" className="btn btn-sm btn-danger" onClick={() => handleDeleteCron(c.id)}>删除</button>
                            </td>
                          </tr>
                        ))}
                        {crons.length === 0 ? <tr><td colSpan={5} className="text-muted">暂无定时任务</td></tr> : null}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            ) : null}

            {/* MODELS & OPENAI API SERVING */}
            {nav === "models" ? (
              <ModelsView showToast={showToast} />
            ) : null}

            {/* SERVICES & SHIP ALERT CONTROL */}
            {nav === "services" ? (
              <ServicesAlertView onAlertChanged={setShipAlert} showToast={showToast} />
            ) : null}

            {/* CLUSTER */}
            {nav === "cluster" ? (
              <>
                <div className="grid-3">
                  {(workersData?.workers ?? []).map((w) => {
                    const slots = Number(w.slots || 0);
                    const active = Number(w.active || 0);
                    const pct = slots > 0 ? Math.min(100, Math.round((active / slots) * 100)) : 0;
                    const badge = w.stale
                      ? { cls: "pill-bad", text: "离线" }
                      : w.drain
                        ? { cls: "pill-warn", text: "排空中" }
                        : active >= slots && slots > 0
                          ? { cls: "pill-live", text: "满载" }
                          : { cls: "pill-ok", text: "在线" };
                    return (
                      <div key={w.id} className="card" style={{ display: "grid", gap: "0.65rem" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <span className="mono" style={{ fontWeight: 700, fontSize: "1rem" }}>{w.id}</span>
                          <span className={`pill ${badge.cls}`}>{badge.text}</span>
                        </div>
                        <div style={{ display: "flex", gap: "0.85rem", fontSize: "0.8rem" }} className="text-muted">
                          <span>槽位 <strong className="mono" style={{ color: "var(--text)" }}>{active}/{slots || "?"}</strong></span>
                          <span>偏差 <strong className={`mono ${Math.abs(w.skewMs ?? 0) > 5000 ? "text-bad" : ""}`}>{w.skewMs != null ? `${Math.round(w.skewMs)}ms` : "—"}</strong></span>
                          {w.os ? <span>{w.os}/{w.arch}</span> : null}
                        </div>
                        <div className="bar-track"><div className="bar-fill" style={{ width: `${pct}%` }} /></div>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <span className="card-sub mono">{w.authError ? `认证异常：${w.authError}` : "Ed25519 节点认证通过"}</span>
                          <button type="button" className={`btn btn-sm ${w.drain ? "btn-primary" : ""}`} onClick={() => handleDrainToggle(w.id, Boolean(w.drain))}>
                            {w.drain ? "恢复接单" : "排空节点"}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {scaleSpecs.length > 0 ? (
                  <div className="card">
                    <div className="card-head">
                      <h2 className="card-title">规格容量与队列水位</h2>
                      <span className="card-sub">按硬件规格分组</span>
                    </div>
                    <div className="grid-3">
                      {scaleSpecs.map((s, idx) => (
                        <div key={s.label || s.spec || idx} style={{ padding: "0.75rem 0.9rem", borderRadius: 10, background: "#0b1018", border: "1px solid var(--border)" }}>
                          <div className="card-sub">{s.label || s.spec || "默认规格"}</div>
                          <div className="mono" style={{ fontSize: "1.2rem", fontWeight: 700, marginTop: "0.2rem" }}>
                            {s.freeSlots ?? s.free ?? 0} 空闲 / {s.totalSlots ?? s.total ?? 0}
                          </div>
                          <div className="card-sub" style={{ marginTop: "0.15rem" }}>在岗 {s.workers ?? 0} 台 · 排队 {s.queued ?? 0}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                <div className="card">
                  <div className="card-head">
                    <div>
                      <h2 className="card-title">生产上线门禁自检 (Prod Preflight)</h2>
                      <span className="card-sub">实时检测四分部、mTLS、证书、时钟偏差与安全策略</span>
                    </div>
                    {preflight ? (
                      <span className={`pill ${preflight.ready ? "pill-ok" : "pill-bad"}`}>
                        {preflight.ready ? `全部通过 · ${preflight.items.length} 项` : `阻塞 ${preflight.blockers} / 警告 ${preflight.warnings}`}
                      </span>
                    ) : null}
                  </div>
                  <div className="grid-3">
                    {(preflight?.items ?? []).map((it) => (
                      <div key={it.id} style={{ display: "flex", gap: "0.55rem", padding: "0.65rem 0.8rem", borderRadius: 10, background: "#0b1018", border: "1px solid var(--border)" }}>
                        <span className={`mos-dot ${it.level === "ok" ? "" : it.level === "warn" ? "warn" : "bad"}`} style={{ marginTop: "0.35rem" }} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 600, fontSize: "0.82rem" }}>{it.title}</div>
                          <div className="card-sub" style={{ fontSize: "0.74rem", wordBreak: "break-word" }}>{it.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            ) : null}

            {/* GOVERNANCE & BACKUPS */}
            {nav === "governance" ? (
              <>
                <div className="grid-2">
                  <div className="card">
                    <div className="card-head">
                      <div>
                        <h2 className="card-title">命名空间配额与用量</h2>
                        <span className="card-sub">命名空间 {quota?.namespace || "mos"}</span>
                      </div>
                    </div>
                    <div className="grid-2" style={{ gap: "0.6rem", marginBottom: "0.9rem" }}>
                      <div style={{ padding: "0.7rem 0.85rem", borderRadius: 10, background: "#0b1018", border: "1px solid var(--border)" }}>
                        <div className="card-sub">并发 / 排队</div>
                        <div className="mono" style={{ fontSize: "1.1rem", fontWeight: 700 }}>{quota?.usage.running ?? 0} / {quota?.quota?.concurrent ?? "不限"}</div>
                      </div>
                      <div style={{ padding: "0.7rem 0.85rem", borderRadius: 10, background: "#0b1018", border: "1px solid var(--border)" }}>
                        <div className="card-sub">CPU 核时</div>
                        <div className="mono" style={{ fontSize: "1.1rem", fontWeight: 700 }}>{quota?.usage.cpuHours ?? 0} / {quota?.quota?.cpuHours ?? "不限"}</div>
                      </div>
                      <div style={{ padding: "0.7rem 0.85rem", borderRadius: 10, background: "#0b1018", border: "1px solid var(--border)" }}>
                        <div className="card-sub">GPU 时</div>
                        <div className="mono" style={{ fontSize: "1.1rem", fontWeight: 700 }}>{quota?.usage.gpuHours ?? 0} / {quota?.quota?.gpuHours ?? "不限"}</div>
                      </div>
                      <div style={{ padding: "0.7rem 0.85rem", borderRadius: 10, background: "#0b1018", border: "1px solid var(--border)" }}>
                        <div className="card-sub">存储 (MiB)</div>
                        <div className="mono" style={{ fontSize: "1.1rem", fontWeight: 700 }}>{quota?.usage.storageMiB ?? 0} / {quota?.quota?.storageMiB ?? "不限"}</div>
                      </div>
                    </div>
                    <form onSubmit={handleSaveQuota} style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "0.55rem" }}>
                      <input className="input" type="number" min={0} placeholder="并发上限 (空=不限)" value={qConcurrent} onChange={(e) => setQConcurrent(e.target.value)} />
                      <input className="input" type="number" min={0} step="any" placeholder="CPU 核时上限" value={qCpu} onChange={(e) => setQCpu(e.target.value)} />
                      <input className="input" type="number" min={0} step="any" placeholder="GPU 时上限" value={qGpu} onChange={(e) => setQGpu(e.target.value)} />
                      <input className="input" type="number" min={0} step="any" placeholder="存储 MiB 上限" value={qStorage} onChange={(e) => setQStorage(e.target.value)} />
                      <button type="submit" className="btn btn-primary" style={{ gridColumn: "1 / -1" }}>保存命名空间配额</button>
                    </form>
                  </div>

                  <div className="card">
                    <div className="card-head">
                      <div>
                        <h2 className="card-title">用户与 RBAC 授权</h2>
                        <span className="card-sub">共 {usersData?.users.length ?? 0} 个登录账号</span>
                      </div>
                      <button type="button" className="btn btn-sm btn-primary" onClick={() => setNewUserModal(true)}>+ 新增用户</button>
                    </div>
                    <div className="table-wrap">
                      <table className="mos-table">
                        <thead>
                          <tr><th>账号</th><th>角色</th><th>操作</th></tr>
                        </thead>
                        <tbody>
                          {(usersData?.users ?? []).map((u) => (
                            <tr key={u.name}>
                              <td className="mono" style={{ fontWeight: 600 }}>{u.name}</td>
                              <td>
                                <select className="select" style={{ height: 30, padding: "0.2rem 0.5rem", width: 118 }} value={u.role ?? ""} onChange={(e) => void handleRoleChange(u.name, e.target.value)}>
                                  <option value="">无权限</option>
                                  <option value="read">只读 (read)</option>
                                  <option value="submit">提交者 (submit)</option>
                                  <option value="ops">运维 (ops)</option>
                                </select>
                              </td>
                              <td>
                                <div style={{ display: "flex", gap: "0.35rem" }}>
                                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => handleRevokeUser(u.name)}>踢下线</button>
                                  <button type="button" className="btn btn-sm btn-danger" disabled={u.name === me?.name} onClick={() => handleDeleteUser(u.name)}>
                                    删除
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                          {!usersData ? <tr><td colSpan={3} className="text-muted">需要运维 (ops) 角色管理用户</td></tr> : null}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>

                <div className="card">
                  <div className="card-head">
                    <div>
                      <h2 className="card-title">灾备快照与 SHA-256 完整性验真</h2>
                      <span className="card-sub">每日 03:30 自动全量备份并保留最近 7 份，手工基线永久保留</span>
                    </div>
                    <button type="button" className="btn btn-primary" disabled={backupBusy} onClick={() => void handleBackupNow()}>
                      {backupBusy ? "正在备份…" : "立即全量备份"}
                    </button>
                  </div>
                  <div className="table-wrap">
                    <table className="mos-table">
                      <thead>
                        <tr><th>快照名称</th><th>类型</th><th>记录数</th><th>对象数</th><th>对象体积</th><th>创建时间</th><th>校验</th></tr>
                      </thead>
                      <tbody>
                        {backups.map((b) => (
                          <tr key={b.name}>
                            <td className="mono">{b.name}</td>
                            <td><span className={`pill ${b.automatic ? "pill-live" : "pill-ok"}`}>{b.automatic ? "自动" : "手工基线"}</span></td>
                            <td className="mono">{b.recordsCount}</td>
                            <td className="mono">{b.objectsCount}</td>
                            <td className="mono text-muted">{fmtBytes(b.totalObjectBytes)}</td>
                            <td className="mono text-muted">{fmtTime(b.createdAt)}</td>
                            <td>
                              <button
                                type="button"
                                className="btn btn-sm"
                                disabled={verifyingBackup === b.name}
                                onClick={() => void handleVerifyBackup(b.name)}
                              >
                                {verifyingBackup === b.name ? "校验中…" : "SHA-256 验真"}
                              </button>
                            </td>
                          </tr>
                        ))}
                        {backups.length === 0 ? <tr><td colSpan={7} className="text-muted">暂无备份或无权限查看</td></tr> : null}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            ) : null}

            {/* AUDIT */}
            {nav === "audit" ? (
              <div className="card">
                <div className="card-head">
                  <div>
                    <h2 className="card-title">安全与操作审计流</h2>
                    <span className="card-sub">共 {filteredAudit.length} 条记录</span>
                  </div>
                  <input className="input" style={{ width: 260 }} placeholder="筛选动作 / 目标 / 操作人 / 错误…" value={auditQuery} onChange={(e) => setAuditQuery(e.target.value)} />
                </div>
                <div className="table-wrap">
                  <table className="mos-table">
                    <thead>
                      <tr><th>结果</th><th>动作</th><th>目标</th><th>主体</th><th>时间</th><th>详情</th></tr>
                    </thead>
                    <tbody>
                      {filteredAudit.slice(0, 80).map((e, i) => (
                        <tr key={e.key || `${e.at}-${i}`}>
                          <td><span className={`pill ${e.ok !== false ? "pill-ok" : "pill-bad"}`}>{e.ok !== false ? "通过" : "拒绝"}</span></td>
                          <td className="mono" style={{ fontWeight: 600 }}>{e.action || "—"}</td>
                          <td className="mono text-muted">{e.target || "—"}</td>
                          <td className="mono">{e.actor || "—"}</td>
                          <td className="mono text-muted">{fmtTime(e.at)}</td>
                          <td className={e.error ? "text-bad" : "text-muted"} style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.error || "—"}</td>
                        </tr>
                      ))}
                      {filteredAudit.length === 0 ? <tr><td colSpan={6} className="text-muted">暂无审计记录或需要运维角色</td></tr> : null}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}

            {/* NEO CHAT */}
            {nav === "neo" ? (
              <div className="neo-chat-wrap">
                <div className="neo-messages">
                  {neoMessages.map((m, idx) => (
                    <div key={idx} className={`neo-msg ${m.role}`}>
                      {m.meta ? <div className="card-sub" style={{ marginBottom: "0.25rem", fontSize: "0.72rem" }}>{m.meta}</div> : null}
                      <div>{m.text}</div>
                    </div>
                  ))}
                  {neoBusy ? <div className="neo-msg assistant text-muted">Neo 正在分析集群状态…</div> : null}
                </div>
                <form className="neo-input-bar" onSubmit={handleNeoSend}>
                  <input
                    className="input"
                    value={neoInput}
                    onChange={(e) => setNeoInput(e.target.value)}
                    placeholder="询问集群健康、任务失败原因、空间使用情况…"
                    disabled={neoBusy}
                  />
                  <button type="submit" className="btn btn-primary" disabled={neoBusy}>发送</button>
                </form>
              </div>
            ) : null}
          </div>
        </main>
      </div>

      <TaskDrawer
        taskId={selectedTaskId}
        onClose={() => setSelectedTaskId(null)}
        onRerun={handleRerun}
        onDelete={handleDeleteTask}
        onToast={showToast}
      />

      {/* Confirm Modal */}
      {confirmModal ? (
        <div className="modal-backdrop" onClick={() => !confirmBusy && setConfirmModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="card-title" style={{ fontSize: "1rem" }}>{confirmModal.title}</h3>
            <p className="card-sub" style={{ margin: 0, fontSize: "0.86rem", color: "var(--text-2)" }}>{confirmModal.body}</p>
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" disabled={confirmBusy} onClick={() => setConfirmModal(null)}>取消</button>
              <button
                type="button"
                className={`btn ${confirmModal.danger ? "btn-danger" : "btn-primary"}`}
                disabled={confirmBusy}
                onClick={async () => {
                  setConfirmBusy(true);
                  try {
                    await confirmModal.onConfirm();
                    setConfirmModal(null);
                  } catch (e) {
                    showToast(e instanceof Error ? e.message : "操作失败", "bad");
                  } finally {
                    setConfirmBusy(false);
                  }
                }}
              >
                {confirmBusy ? "执行中…" : (confirmModal.confirmLabel || "确认")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Change Password Modal */}
      {pwdModalOpen ? (
        <div className="modal-backdrop" onClick={() => !pwdBusy && setPwdModalOpen(false)}>
          <form className="modal" onSubmit={handlePasswordChange} onClick={(e) => e.stopPropagation()}>
            <h3 className="card-title" style={{ fontSize: "1rem" }}>修改登录密码（{me?.name}）</h3>
            <label className="field">
              <span className="field-label">当前密码</span>
              <input className="input" type="password" required value={pwdOld} onChange={(e) => setPwdOld(e.target.value)} />
            </label>
            <label className="field">
              <span className="field-label">新密码（至少 8 位）</span>
              <input className="input" type="password" required minLength={8} value={pwdNew} onChange={(e) => setPwdNew(e.target.value)} />
            </label>
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" disabled={pwdBusy} onClick={() => setPwdModalOpen(false)}>取消</button>
              <button type="submit" className="btn btn-primary" disabled={pwdBusy}>{pwdBusy ? "提交中…" : "更新密码"}</button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Create User Modal */}
      {newUserModal ? (
        <div className="modal-backdrop" onClick={() => setNewUserModal(false)}>
          <form className="modal" onSubmit={handleCreateUser} onClick={(e) => e.stopPropagation()}>
            <h3 className="card-title" style={{ fontSize: "1rem" }}>新增 / 重置登录账号</h3>
            <label className="field">
              <span className="field-label">用户名</span>
              <input className="input" required value={newUserName} onChange={(e) => setNewUserName(e.target.value)} placeholder="字母/数字/点/下划线" />
            </label>
            <label className="field">
              <span className="field-label">初始密码（至少 8 位）</span>
              <input className="input" type="password" required minLength={8} value={newUserPass} onChange={(e) => setNewUserPass(e.target.value)} />
            </label>
            <label className="field">
              <span className="field-label">初始角色</span>
              <select className="select" value={newUserRole} onChange={(e) => setNewUserRole(e.target.value as "read" | "submit" | "ops")}>
                <option value="read">只读 (read)</option>
                <option value="submit">提交者 (submit)</option>
                <option value="ops">运维 (ops)</option>
              </select>
            </label>
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setNewUserModal(false)}>取消</button>
              <button type="submit" className="btn btn-primary">确认保存</button>
            </div>
          </form>
        </div>
      ) : null}

      {toast ? <div className={`mos-toast ${toast.kind}`}>{toast.msg}</div> : null}
    </div>
  );
}
