/** 控制台强类型 API 客户端：统一带凭证、401 跳登录、错误解包。 */

export type MeInfo = {
  authenticated: boolean;
  loginRequired: boolean;
  name: string;
  namespace: string;
  defaultNamespace?: string;
  namespaces?: string[];
  role: "read" | "submit" | "ops" | null;
  expiresAt?: number;
};

export type CronJobItem = {
  id: string;
  intervalSec: number;
  shell: string | null;
  command: string[] | null;
  program: string | null;
  lastRunAt: number;
  dailyAt?: string | null;
  weekdays?: boolean;
};

export type PlaneInfo = {
  ok: boolean;
  title: string;
  ms?: number;
};

export type StatusData = {
  namespace: string;
  lead: string;
  planes: PlaneInfo[];
  ready: number;
  planeCount: number;
  host: string;
  startedAt: string;
  uptimeSec: number;
  now: string;
  load: { "1m": number; "5m": number; "15m": number } | null;
  runtime: { alive: number; queued: number; running: number; succeeded: number; failed: number } | null;
  tasks: {
    total: number;
    queued: number;
    running: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    rejected: number;
    other: number;
  };
  uploads: { recent: number; bytes: number };
  storage: {
    namespace: string;
    record: { ok: boolean; title: string; note: string; taskRecords: number };
    files: { ok: boolean; title: string; note: string; lost: number; liveBlocks: number; dataReplicas: number };
  };
};

export type FileRef = { bucket: string; key: string };

export type TaskView = {
  id: string;
  status?: string;
  state?: string;
  statePhrase?: string;
  verified?: boolean;
  verifyReasons?: string[];
  durationMs?: number;
  stages?: Record<string, number | undefined>;
  traceId?: string;
  program?: string;
  programPath?: string | null;
  ui?: { kind?: string; url?: string; note?: string; display?: string; rfbPort?: number };
  cargo?: { record: boolean; result: boolean; files: number; filesOk: number; phrase: string };
  source?: string;
  canRerun?: boolean;
  canViewResult?: boolean;
  inputs?: FileRef[];
  files?: FileRef[];
  outputs?: { bucket: string; log?: string; result?: string };
  node?: string;
  runtime?: {
    status?: string;
    phrase?: string;
    live?: boolean;
    attempt?: number;
    maxAttempts?: number;
    exitCode?: number | null;
    lastError?: string | null;
    command?: string;
    createdAt?: string;
    updatedAt?: string;
    timeoutSec?: number;
  };
};

export type TaskDetail = TaskView & {
  logText?: string;
  resultText?: string;
  businessFiles?: { bucket: string; key: string; text: string; empty: boolean; missing: boolean }[];
};

export type WorkerInfo = {
  id: string;
  os?: string;
  arch?: string;
  slots?: number;
  active?: number;
  drain?: boolean;
  stale?: boolean;
  late?: boolean;
  skewMs?: number;
  labels?: string[];
  authError?: string;
};

export type WorkersResponse = {
  namespace: string;
  workers: WorkerInfo[];
  summary: {
    total: number;
    online: number;
    busy: number;
    late: number;
    offline: number;
    draining: number;
  };
  host: { memUsedPct?: number; diskFreePct?: number; tlsDaysLeft?: number };
};

export type ScaleSpec = {
  label?: string;
  spec?: string;
  workers?: number;
  freeSlots?: number;
  totalSlots?: number;
  free?: number;
  total?: number;
  queued?: number;
};

export type PreflightReport = {
  mode: string;
  ready: boolean;
  blockers: number;
  warnings: number;
  items: { id: string; level: "ok" | "warn" | "blocker"; title: string; detail: string }[];
};

export type QuotaResponse = {
  namespace: string;
  quota: { concurrent?: number; cpuHours?: number; gpuHours?: number; storageMiB?: number } | null;
  usage: { running: number; cpuHours: number; gpuHours: number; storageMiB: number };
};

export type UsersResponse = {
  namespace: string;
  users: { name: string; role: string | null; roles: Record<string, string> }[];
};

export type BackupItem = {
  name: string;
  createdAt: string;
  namespace: string;
  recordsCount: number;
  objectsCount: number;
  totalObjectBytes: number;
  automatic: boolean;
};

export type AuditEntry = {
  key?: string;
  at?: string;
  actor?: string;
  action?: string;
  target?: string;
  ok?: boolean;
  error?: string;
};

export type ProgramInfo = {
  name: string;
  path: string;
  description: string;
  gui: boolean;
};

export type StoredFile = {
  bucket: string;
  key: string;
  bytes: number;
  lastModified: string;
};

export type ShipAlertLevel = "normal" | "yellow" | "red-alert";

export type ShipAlertState = {
  level: ShipAlertLevel;
  reason: string;
  updatedBy: string;
  updatedAt: string;
  lastHealedCount?: number;
  lastScaledDownCount?: number;
  lastPreemptedCount?: number;
};

export type ManagedServiceItem = {
  name: string;
  namespace: string;
  replicas: number;
  desired: number;
  healthy: number;
  zonesCovered: number;
  stateful?: boolean;
  criticality: "mission-critical" | "essential" | "normal" | "sheddable";
  alertReplicas?: Partial<Record<ShipAlertLevel, number>>;
  instances: { id: string; nodeId: string; zone?: string; healthy: boolean; online: boolean }[];
};

export type ReconcilerStatus = {
  enabled: boolean;
  intervalSec: number;
  runs: number;
  totalHealed: number;
  lastRunAt: string | null;
  lastDesired: number;
  lastHealthy: number;
  lastUnschedulable: number;
  lastError: string | null;
};

export type ServicesResponse = {
  alert: ShipAlertState;
  onlineNodes: number;
  services: ManagedServiceItem[];
  reconciler?: ReconcilerStatus;
};

export type RtReleaseRecord = {
  id: string;
  version: string;
  slot: "A" | "B";
  approvers: string[];
  approved: boolean;
  reason?: string;
  matchedRtNodes: number;
  by: string;
  at: string;
};

export type ModelEngine = "mlx-lm" | "llama-server" | "vllm" | "ollama" | "custom" | "builtin-echo";

export type ModelReplicaStatus = {
  id: string;
  index: number;
  endpoint: string;
  port: number | null;
  pid: number | null;
  phase: "starting" | "ready" | "unhealthy" | "stopped" | "error";
  restarts: number;
  startedAt: string;
  lastReadyAt: string | null;
  lastError: string | null;
  logs: string[];
};

export type ModelStatusView = {
  spec: {
    name: string;
    namespace: string;
    engine: ModelEngine;
    source: { kind: "local" | "s3dfs" | "hf" | "ollama" | "url"; ref: string; bucket?: string };
    adapterPath?: string;
    replicas: number;
    maxTokens?: number;
    ctxSize?: number;
    publicApi: boolean;
    enabled: boolean;
  };
  readyReplicas: number;
  totalReplicas: number;
  phase: "ready" | "starting" | "degraded" | "stopped" | "error";
  replicas: ModelReplicaStatus[];
  stats: {
    requests: number;
    errors: number;
    promptTokens: number;
    completionTokens: number;
    lastLatencyMs: number | null;
    avgLatencyMs: number | null;
  };
};

export type PublicModelApiKey = {
  id: string;
  name: string;
  prefix: string;
  namespace: string;
  models: string[];
  rpmLimit: number;
  createdBy: string;
  createdAt: string;
  expiresAt?: string | null;
};

export type RuntimeReplicaView = {
  id: string;
  index: number;
  endpoint: string;
  port: number | null;
  pid: number | null;
  state: "starting" | "ready" | "unhealthy" | "draining" | "stopped" | "error";
  consecutiveFails: number;
  restarts: number;
  startedAt: string;
  lastReadyAt: string | null;
  lastError: string | null;
  logs: string[];
};

export type PublishedEndpointView = {
  id: string;
  nodeId: string;
  zone?: string;
  url: string;
  port: number | null;
  state: "starting" | "ready" | "unhealthy" | "draining" | "stopped" | "error";
};

export type RuntimeServiceView = {
  spec: {
    name: string;
    namespace: string;
    command?: string[];
    upstreams?: string[];
    artifact?: { bucket?: string; key: string; sha256?: string };
    state?: { bucket?: string; key: string; syncIntervalSec?: number };
    replicas: number;
    health?: { path?: string };
    routePrefix?: string;
    stripPrefix?: boolean;
    publicApi?: boolean;
    enabled: boolean;
  };
  routePrefix: string;
  desiredReplicas: number;
  clusterReadyReplicas: number;
  clusterTotalReplicas: number;
  phase: "ready" | "starting" | "degraded" | "stopped" | "error";
  assignment: {
    totalDesired: number;
    byNode: Record<string, number>;
    nodeZones: Record<string, string>;
  };
  endpoints: PublishedEndpointView[];
  localView?: {
    replicas: RuntimeReplicaView[];
    storage?: {
      artifactDir?: string;
      artifactSha256?: string;
      artifactCached?: boolean;
      stateDir?: string;
      stateRestored?: boolean;
      lastStateSyncAt?: string | null;
      stateSyncCount?: number;
      lastStateError?: string | null;
    };
  } | null;
  stats: {
    requests: number;
    errors: number;
    failovers: number;
    lastLatencyMs: number | null;
    avgLatencyMs: number | null;
  };
};

const NS_STORAGE_KEY = "mos.active.namespace";

export function getActiveNamespace(): string {
  if (typeof window === "undefined") return "";
  return localStorage.getItem(NS_STORAGE_KEY) || "";
}

export function setActiveNamespace(ns: string): void {
  if (typeof window === "undefined") return;
  if (ns.trim()) localStorage.setItem(NS_STORAGE_KEY, ns.trim());
  else localStorage.removeItem(NS_STORAGE_KEY);
}

export async function apiFetch<T = unknown>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const activeNs = getActiveNamespace();
  if (activeNs && !headers.has("x-mos-namespace")) {
    headers.set("x-mos-namespace", activeNs);
  }
  const res = await fetch(url, { credentials: "include", ...init, headers });
  if (res.status === 401 && !url.startsWith("/api/login")) {
    if (typeof window !== "undefined") window.location.replace("/login");
    throw new Error("会话已失效，正在前往登录");
  }
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    // keep raw text
  }
  if (!res.ok) {
    const errObj = parsed as { error?: string } | null;
    throw new Error((typeof errObj === "object" && errObj?.error) || (typeof parsed === "string" && parsed) || res.statusText);
  }
  return parsed as T;
}

export function fmtBytes(bytes: number | undefined): string {
  const n = Number(bytes ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let v = n;
  let i = -1;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 1 : 2)} ${units[i]}`;
}

export function fmtUptime(sec: number | undefined): string {
  const n = Math.max(0, Math.floor(Number(sec ?? 0)));
  const d = Math.floor(n / 86400);
  const h = Math.floor((n % 86400) / 3600);
  const m = Math.floor((n % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${n % 60}s`;
}

export function fmtDuration(ms: number | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

export function fmtTime(iso: string | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}
