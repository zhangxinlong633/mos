/**
 * Matrix-OS 通用“不掉线 + 多副本”常驻服务运行引擎（纯平台层，完全与业务解耦）。
 *
 * 平台职责边界：
 * - 只负责：多副本拉起、持续健康探活、故障摘流、崩溃指数退避自愈、无损动态扩缩容、
 *   先启后停无损滚动重启、任意 HTTP/SSE 流量负载均衡与自动切备；
 * - 绝不感知业务：里面跑的是大模型（MLX/vLLM/GGUF）、仓库系统、Web API、还是仿真服务，
 *   全由业务通过声明清单（command / upstreams / health / replicas / routePrefix）自行决定。
 */
import path from "node:path";
import type { Resources } from "./resources.ts";
import {
  checkpointStateToS3,
  hydrateStateFromS3,
  prepareArtifactFromS3,
  type ArtifactSpec,
  type S3StorageAdapter,
  type StateSpec,
} from "./runtime-storage.ts";

export type ReplicaHealthSpec = {
  /** HTTP 探活路径（例如 "/health"、"/v1/models"）；留空则仅按进程存活判定 */
  path?: string;
  intervalMs?: number;
  timeoutMs?: number;
  /** 连续探活失败多少次后标记 unhealthy 并摘除流量，默认 2 */
  failThreshold?: number;
};

export type ReplicaServiceSpec = {
  name: string;
  namespace: string;
  /** 业务自定的启动命令数组，支持 {PORT}、{HOST}、{REPLICA_INDEX}、{SERVICE_NAME} 占位符 */
  command?: string[];
  /** 业务自定的外部上游地址列表（跨机/已有进程模式），与 command 二选一 */
  upstreams?: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** 程序包存放在 S3DFS：各物理机自动拉取、校验 SHA-256、本地缓存解压到 {ARTIFACT_DIR} */
  artifact?: ArtifactSpec;
  /** 程序状态存放在 S3DFS：启动自动恢复到 {STATE_DIR}，运行中按变更周期快照回存，停机自动落盘 */
  state?: StateSpec;
  /** 期望常驻副本数（0–32） */
  replicas: number;
  health?: ReplicaHealthSpec;
  /** 对外 HTTP 挂载路径前缀，默认 `/svc/${name}` */
  routePrefix?: string;
  /** 转发到业务进程时是否剥离 routePrefix（默认 true：/svc/foo/bar -> /bar） */
  stripPrefix?: boolean;
  /** 是否允许外部携带 mos_sk_... API Key 访问，默认 true */
  publicApi?: boolean;
  resources?: Resources;
  /** 通用运行策略模式下的目标副本数覆写（模式名由业务/运维自行约定，平台不写死业务词） */
  policyReplicas?: Record<string, number>;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ReplicaState = "starting" | "ready" | "unhealthy" | "draining" | "stopped" | "error";

export type ReplicaView = {
  id: string;
  index: number;
  endpoint: string;
  port: number | null;
  pid: number | null;
  state: ReplicaState;
  consecutiveFails: number;
  restarts: number;
  startedAt: string;
  lastReadyAt: string | null;
  lastError: string | null;
  logs: string[];
};

export type ReplicaServiceView = {
  spec: ReplicaServiceSpec;
  routePrefix: string;
  readyReplicas: number;
  totalReplicas: number;
  phase: "ready" | "starting" | "degraded" | "stopped" | "error";
  replicas: ReplicaView[];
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
  stats: {
    requests: number;
    errors: number;
    failovers: number;
    lastLatencyMs: number | null;
    avgLatencyMs: number | null;
  };
};

export function cleanRuntimeServiceName(raw: string): string {
  const name = raw.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name)) {
    throw new Error("服务名只能包含字母、数字、点、下划线和短横线，且长度 1-64");
  }
  return name;
}

export function normalizeRoutePrefix(name: string, raw?: string): string {
  const fallback = `/svc/${name}`;
  const cleaned = (raw ?? "").trim();
  if (!cleaned) return fallback;
  if (!cleaned.startsWith("/") || cleaned.includes("..")) {
    throw new Error("routePrefix 必须以 / 开头且不能包含 ..");
  }
  return cleaned.length > 1 ? cleaned.replace(/\/+$/, "") : cleaned;
}

export function renderCommandTemplate(
  command: string[],
  vars: { host: string; port: number; index: number; name: string; artifactDir?: string; artifactFile?: string; stateDir?: string },
): string[] {
  return command.map((part) =>
    part
      .replaceAll("{HOST}", vars.host)
      .replaceAll("{PORT}", String(vars.port))
      .replaceAll("{REPLICA_INDEX}", String(vars.index))
      .replaceAll("{SERVICE_NAME}", vars.name)
      .replaceAll("{ARTIFACT_DIR}", vars.artifactDir ?? "")
      .replaceAll("{ARTIFACT_FILE}", vars.artifactFile ?? "")
      .replaceAll("{STATE_DIR}", vars.stateDir ?? ""),
  );
}

type LiveReplica = {
  id: string;
  index: number;
  endpoint: string;
  port: number | null;
  proc: ReturnType<typeof Bun.spawn> | null;
  state: ReplicaState;
  consecutiveFails: number;
  restarts: number;
  startedAt: string;
  lastReadyAt: string | null;
  lastError: string | null;
  logs: string[];
  stopping: boolean;
  restartTimer: ReturnType<typeof setTimeout> | null;
};

type LiveService = {
  spec: ReplicaServiceSpec;
  routePrefix: string;
  replicas: LiveReplica[];
  rrCursor: number;
  nextIndex: number;
  artifactDir?: string;
  artifactFile?: string;
  artifactSha256?: string;
  artifactCached?: boolean;
  stateDir?: string;
  stateRestored?: boolean;
  lastStateHash?: string | null;
  lastStateSyncAt?: string | null;
  stateSyncCount: number;
  lastStateError?: string | null;
  stateTimer: ReturnType<typeof setInterval> | null;
  stateSyncing: boolean;
  stats: {
    requests: number;
    errors: number;
    failovers: number;
    lastLatencyMs: number | null;
    totalLatencyMs: number;
  };
};

function pushLogs(buf: string[], raw: string) {
  for (const line of raw.split(/\r?\n/)) {
    const s = line.trimEnd();
    if (!s) continue;
    buf.push(s.slice(0, 500));
    if (buf.length > 80) buf.shift();
  }
}

async function drainLogStream(stream: ReadableStream<Uint8Array> | number | null | undefined, buf: string[]) {
  if (!stream || typeof stream === "number") return;
  const reader = stream.getReader();
  const dec = new TextDecoder();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) pushLogs(buf, dec.decode(value, { stream: true }));
    }
  } catch {
    // closed
  }
}

/** 通用不掉线多副本运行引擎：托管任意业务命令或外部上游，提供无损扩缩容、滚动重启与不断流反代。 */
export class ReplicaRuntime {
  private services = new Map<string, LiveService>();
  private usedPorts = new Set<number>();
  private nextPort: number;
  private host: string;
  private probeTimer: ReturnType<typeof setInterval> | null = null;
  private artifactCacheDir: string;
  private stateRootDir: string;

  constructor(
    private opts: {
      root: string;
      basePort?: number;
      maxPort?: number;
      host?: string;
      probeIntervalMs?: number;
      storage?: S3StorageAdapter;
      artifactCacheDir?: string;
      stateRootDir?: string;
    },
  ) {
    this.nextPort = opts.basePort ?? 19100;
    this.host = opts.host ?? "127.0.0.1";
    this.artifactCacheDir = opts.artifactCacheDir ?? path.join(opts.root, "var/runtime-artifacts");
    this.stateRootDir = opts.stateRootDir ?? path.join(opts.root, "var/runtime-state");
    const interval = opts.probeIntervalMs ?? 5000;
    if (interval > 0) {
      this.probeTimer = setInterval(() => void this.probeAll(), interval);
      this.probeTimer.unref?.();
    }
  }

  private allocPort(): number {
    const minP = this.opts.basePort ?? 19100;
    const maxP = this.opts.maxPort ?? 19999;
    const span = Math.max(1, maxP - minP + 1);
    for (let i = 0; i < span; i += 1) {
      const p = this.nextPort;
      this.nextPort = p >= maxP ? minP : p + 1;
      if (!this.usedPorts.has(p)) {
        this.usedPorts.add(p);
        return p;
      }
    }
    throw new Error("常驻服务端口池已耗尽");
  }

  private releasePort(port: number | null) {
    if (port !== null) this.usedPorts.delete(port);
  }

  /**
   * 声明式应用服务规格：
   * - 仅改变副本数（command/env/health 未变）时执行无损热扩缩容，绝不重启现有健康副本；
   * - 修改启动命令或环境时自动重建副本。
   */
  async apply(rawSpec: ReplicaServiceSpec): Promise<ReplicaServiceView> {
    const name = cleanRuntimeServiceName(rawSpec.name);
    const routePrefix = normalizeRoutePrefix(name, rawSpec.routePrefix);
    const spec: ReplicaServiceSpec = {
      ...rawSpec,
      name,
      routePrefix,
      stripPrefix: rawSpec.stripPrefix !== false,
      publicApi: rawSpec.publicApi !== false,
      enabled: rawSpec.enabled !== false,
      replicas: Math.max(0, Math.min(32, Math.round(Number(rawSpec.replicas) || 0))),
    };
    if (!spec.command?.length && !spec.upstreams?.length) {
      throw new Error("业务服务必须声明启动命令 command 或外部上游列表 upstreams");
    }

    const existing = this.services.get(name);
    const sameRuntimeConfig = Boolean(
      existing
      && existing.spec.enabled === spec.enabled
      && JSON.stringify(existing.spec.command ?? []) === JSON.stringify(spec.command ?? [])
      && JSON.stringify(existing.spec.upstreams ?? []) === JSON.stringify(spec.upstreams ?? [])
      && JSON.stringify(existing.spec.env ?? {}) === JSON.stringify(spec.env ?? {})
      && JSON.stringify(existing.spec.artifact ?? null) === JSON.stringify(spec.artifact ?? null)
      && JSON.stringify(existing.spec.state ?? null) === JSON.stringify(spec.state ?? null)
      && existing.spec.cwd === spec.cwd,
    );

    if (existing && sameRuntimeConfig && spec.command?.length) {
      existing.spec = spec;
      existing.routePrefix = routePrefix;
      await this.scaleTo(existing, spec.enabled ? spec.replicas : 0);
      return this.viewOf(name)!;
    }

    if (existing) await this.remove(name);

    const live: LiveService = {
      spec,
      routePrefix,
      replicas: [],
      rrCursor: 0,
      nextIndex: 0,
      stateSyncCount: 0,
      stateTimer: null,
      stateSyncing: false,
      stats: { requests: 0, errors: 0, failovers: 0, lastLatencyMs: null, totalLatencyMs: 0 },
    };

    // 1. 准备 S3DFS 程序包（如声明 artifact）
    if (spec.enabled && spec.artifact?.key) {
      if (!this.opts.storage) {
        throw new Error("服务声明了 S3DFS artifact，但当前运行引擎未注入存储适配器");
      }
      const prep = await prepareArtifactFromS3(spec.artifact, this.artifactCacheDir, this.opts.storage);
      live.artifactDir = prep.artifactDir;
      live.artifactFile = prep.entryFile;
      live.artifactSha256 = prep.sha256;
      live.artifactCached = prep.cached;
    }

    // 2. 启动前从 S3DFS 恢复程序状态（如声明 state）
    if (spec.enabled && spec.state?.key) {
      if (!this.opts.storage) {
        throw new Error("服务声明了 S3DFS state，但当前运行引擎未注入存储适配器");
      }
      const stateDir = path.join(this.stateRootDir, name);
      const hydrated = await hydrateStateFromS3(spec.state, stateDir, this.opts.storage);
      live.stateDir = hydrated.stateDir;
      live.stateRestored = hydrated.restored;
      live.lastStateHash = hydrated.sha256;
      const syncSec = spec.state.syncIntervalSec === undefined ? 30 : Math.max(0, Math.round(spec.state.syncIntervalSec));
      if (syncSec > 0) {
        live.stateTimer = setInterval(() => void this.checkpointService(live), syncSec * 1000);
        live.stateTimer.unref?.();
      }
    }

    this.services.set(name, live);

    if (!spec.enabled) return this.viewOf(name)!;

    if (spec.upstreams?.length) {
      for (const rawUrl of spec.upstreams) {
        const endpoint = rawUrl.trim().replace(/\/+$/, "");
        if (!endpoint) continue;
        const idx = live.nextIndex++;
        live.replicas.push({
          id: `${name}-ext-${idx}`,
          index: idx,
          endpoint,
          port: null,
          proc: null,
          state: "starting",
          consecutiveFails: 0,
          restarts: 0,
          startedAt: new Date().toISOString(),
          lastReadyAt: null,
          lastError: null,
          logs: [`external upstream ${endpoint}`],
          stopping: false,
          restartTimer: null,
        });
      }
      await this.probeService(live);
      return this.viewOf(name)!;
    }

    await this.scaleTo(live, spec.replicas);
    return this.viewOf(name)!;
  }

  /** 无损动态扩缩容：扩容只增新副本、缩容先摘流再停多余副本，现有健康副本零中断。 */
  async scale(name: string, targetReplicas: number): Promise<ReplicaServiceView> {
    const live = this.services.get(name);
    if (!live) throw new Error(`未找到服务 ${name}`);
    const desired = Math.max(0, Math.min(32, Math.round(targetReplicas)));
    live.spec = { ...live.spec, replicas: desired, updatedAt: new Date().toISOString() };
    await this.scaleTo(live, live.spec.enabled ? desired : 0);
    return this.viewOf(name)!;
  }

  private async scaleTo(live: LiveService, desired: number): Promise<void> {
    if (!live.spec.command?.length) return;
    // 扩容：补齐新副本
    const added: LiveReplica[] = [];
    while (live.replicas.length < desired) {
      const rep = this.createAndSpawnReplica(live);
      live.replicas.push(rep);
      added.push(rep);
    }
    if (added.length > 0) {
      await this.waitUntilReady(live, added, 1200);
    }
    // 缩容：优先停掉非 ready 副本，再停末尾多余副本，先标 draining 摘除流量
    while (live.replicas.length > desired) {
      const nonReadyIdx = live.replicas.findIndex((r) => r.state !== "ready");
      const pickIdx = nonReadyIdx >= 0 ? nonReadyIdx : live.replicas.length - 1;
      const [removed] = live.replicas.splice(pickIdx, 1);
      if (removed) await this.stopReplica(removed);
    }
  }

  /**
   * 无损滚动重启（先启后停）：
   * 逐个拉起新副本并等新副本健康探活通过（Ready）后，才摘流并停止旧副本，保证服务不断线。
   */
  async rollingRestart(name: string, readyWaitMs = 6000): Promise<{ view: ReplicaServiceView; replaced: number }> {
    const live = this.services.get(name);
    if (!live) throw new Error(`未找到服务 ${name}`);
    if (!live.spec.command?.length) {
      await this.probeService(live);
      return { view: this.viewOf(name)!, replaced: 0 };
    }
    const oldList = [...live.replicas];
    let replaced = 0;
    for (const oldRep of oldList) {
      const fresh = this.createAndSpawnReplica(live);
      live.replicas.push(fresh);
      const ok = await this.waitUntilReady(live, [fresh], readyWaitMs);
      if (!ok) {
        // 新副本没起来：自动回滚摘除坏副本，保留旧健康副本不断线！
        const idx = live.replicas.indexOf(fresh);
        if (idx >= 0) live.replicas.splice(idx, 1);
        await this.stopReplica(fresh);
        throw new Error(`滚动重启中止：新副本 ${fresh.id} 未在 ${readyWaitMs}ms 内就绪，已保留旧副本运行`);
      }
      // 新副本就绪，摘除并停止旧副本
      const oldIdx = live.replicas.indexOf(oldRep);
      if (oldIdx >= 0) live.replicas.splice(oldIdx, 1);
      await this.stopReplica(oldRep);
      replaced += 1;
    }
    return { view: this.viewOf(name)!, replaced };
  }

  private createAndSpawnReplica(live: LiveService): LiveReplica {
    const idx = live.nextIndex++;
    const port = this.allocPort();
    const replica: LiveReplica = {
      id: `${live.spec.name}-r${idx}`,
      index: idx,
      endpoint: `http://${this.host}:${port}`,
      port,
      proc: null,
      state: "starting",
      consecutiveFails: 0,
      restarts: 0,
      startedAt: new Date().toISOString(),
      lastReadyAt: null,
      lastError: null,
      logs: [],
      stopping: false,
      restartTimer: null,
    };
    this.spawnProcess(live, replica);
    return replica;
  }

  private spawnProcess(live: LiveService, replica: LiveReplica) {
    if (replica.stopping || replica.port === null || !live.spec.command?.length) return;
    const cmd = renderCommandTemplate(live.spec.command, {
      host: this.host,
      port: replica.port,
      index: replica.index,
      name: live.spec.name,
      artifactDir: live.artifactDir,
      artifactFile: live.artifactFile,
      stateDir: live.stateDir,
    });
    const cwd = live.spec.cwd
      ? path.resolve(this.opts.root, live.spec.cwd)
      : (live.artifactDir ?? this.opts.root);
    const env: Record<string, string | undefined> = {
      ...process.env,
      ...(live.spec.env ?? {}),
      PORT: String(replica.port),
      HOST: this.host,
      MOS_SERVICE_NAME: live.spec.name,
      MOS_REPLICA_ID: replica.id,
      MOS_REPLICA_INDEX: String(replica.index),
      ...(live.artifactDir ? { MOS_ARTIFACT_DIR: live.artifactDir } : {}),
      ...(live.artifactFile ? { MOS_ARTIFACT_FILE: live.artifactFile } : {}),
      ...(live.stateDir ? { MOS_STATE_DIR: live.stateDir } : {}),
    };
    pushLogs(replica.logs, `[mos-runtime] spawn: ${cmd.join(" ")}`);
    try {
      const proc = Bun.spawn(cmd, { cwd, env, stdout: "pipe", stderr: "pipe" });
      replica.proc = proc;
      replica.state = live.spec.health?.path ? "starting" : "ready";
      if (!live.spec.health?.path) replica.lastReadyAt = new Date().toISOString();
      replica.startedAt = new Date().toISOString();
      void drainLogStream(proc.stdout, replica.logs);
      void drainLogStream(proc.stderr, replica.logs);

      void proc.exited.then((code) => {
        replica.proc = null;
        if (replica.stopping) {
          replica.state = "stopped";
          return;
        }
        replica.state = "error";
        replica.lastError = `进程异常退出 (exitCode=${code})`;
        pushLogs(replica.logs, `[mos-runtime] exited code=${code}`);
        // 自动退避自愈重启（不掉线核心保障）
        replica.restarts += 1;
        const delayMs = Math.min(15_000, 500 * 2 ** Math.min(5, replica.restarts - 1));
        replica.restartTimer = setTimeout(() => {
          replica.restartTimer = null;
          this.spawnProcess(live, replica);
        }, delayMs);
        replica.restartTimer.unref?.();
      });
    } catch (err) {
      replica.state = "error";
      replica.lastError = err instanceof Error ? err.message : String(err);
      pushLogs(replica.logs, `[mos-runtime] spawn error: ${replica.lastError}`);
    }
  }

  private async waitUntilReady(live: LiveService, targets: LiveReplica[], maxMs: number): Promise<boolean> {
    const deadline = Date.now() + maxMs;
    while (Date.now() < deadline) {
      await Promise.all(targets.map((r) => this.probeReplica(live, r)));
      if (targets.every((r) => r.state === "ready")) return true;
      if (targets.some((r) => r.state === "error" && !r.restartTimer)) return false;
      await Bun.sleep(100);
    }
    return targets.every((r) => r.state === "ready");
  }

  private async stopReplica(replica: LiveReplica): Promise<void> {
    replica.stopping = true;
    replica.state = "draining";
    if (replica.restartTimer) {
      clearTimeout(replica.restartTimer);
      replica.restartTimer = null;
    }
    const proc = replica.proc;
    replica.proc = null;
    if (proc) {
      try {
        proc.kill("SIGTERM");
        await Promise.race([proc.exited, Bun.sleep(2000)]);
        if (proc.exitCode === null) proc.kill("SIGKILL");
      } catch {
        // already stopped
      }
    }
    replica.state = "stopped";
    this.releasePort(replica.port);
  }

  /** 手动或定时把服务当前 {STATE_DIR} 快照回存至 S3DFS（内容未变化时自动跳过上传）。 */
  async checkpointNow(name: string): Promise<{ uploaded: boolean; sha256: string | null; bytes: number }> {
    const live = this.services.get(name);
    if (!live) throw new Error(`未找到服务 ${name}`);
    return this.checkpointService(live);
  }

  private async checkpointService(live: LiveService): Promise<{ uploaded: boolean; sha256: string | null; bytes: number }> {
    if (!live.spec.state?.key || !live.stateDir || !this.opts.storage || live.stateSyncing) {
      return { uploaded: false, sha256: live.lastStateHash ?? null, bytes: 0 };
    }
    live.stateSyncing = true;
    try {
      const res = await checkpointStateToS3(live.spec.state, live.stateDir, this.opts.storage, live.lastStateHash);
      if (res.uploaded) {
        live.lastStateHash = res.sha256;
        live.lastStateSyncAt = new Date().toISOString();
        live.stateSyncCount += 1;
        live.lastStateError = null;
      }
      return res;
    } catch (err) {
      live.lastStateError = err instanceof Error ? err.message : String(err);
      return { uploaded: false, sha256: live.lastStateHash ?? null, bytes: 0 };
    } finally {
      live.stateSyncing = false;
    }
  }

  async remove(name: string): Promise<void> {
    const live = this.services.get(name);
    if (!live) return;
    this.services.delete(name);
    if (live.stateTimer) {
      clearInterval(live.stateTimer);
      live.stateTimer = null;
    }
    await Promise.all(live.replicas.map((r) => this.stopReplica(r)));
    // 业务进程优雅退出后做最后一次状态快照回存至 S3DFS，保证跨机漂移不丢数据
    await this.checkpointService(live).catch(() => {});
  }

  async stopAll(): Promise<void> {
    if (this.probeTimer) {
      clearInterval(this.probeTimer);
      this.probeTimer = null;
    }
    await Promise.all([...this.services.keys()].map((n) => this.remove(n)));
  }

  async probeAll(): Promise<void> {
    await Promise.all([...this.services.values()].map((svc) => this.probeService(svc)));
  }

  async probeService(live: LiveService): Promise<void> {
    await Promise.all(live.replicas.map((r) => this.probeReplica(live, r)));
  }

  private async probeReplica(live: LiveService, replica: LiveReplica): Promise<void> {
    if (replica.stopping || replica.state === "stopped" || replica.state === "draining") return;
    if (live.spec.command?.length && !replica.proc) return;
    const healthPath = live.spec.health?.path?.trim();
    if (!healthPath) {
      replica.state = "ready";
      replica.lastReadyAt = new Date().toISOString();
      replica.consecutiveFails = 0;
      return;
    }
    const timeoutMs = live.spec.health?.timeoutMs ?? 2500;
    const threshold = Math.max(1, live.spec.health?.failThreshold ?? 2);
    try {
      const res = await fetch(`${replica.endpoint}${healthPath}`, {
        method: "GET",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) {
        replica.state = "ready";
        replica.consecutiveFails = 0;
        replica.lastReadyAt = new Date().toISOString();
        replica.lastError = null;
      } else {
        replica.consecutiveFails += 1;
        replica.lastError = `health HTTP ${res.status}`;
        if (replica.state === "ready" && replica.consecutiveFails >= threshold) {
          replica.state = "unhealthy";
        }
      }
    } catch (err) {
      replica.consecutiveFails += 1;
      replica.lastError = err instanceof Error ? err.message : "probe failed";
      if (replica.state === "ready" && replica.consecutiveFails >= threshold) {
        replica.state = "unhealthy";
      }
    }
  }

  /** 根据请求路径匹配对应的对外托管业务服务（最长前缀优先）。 */
  matchRoute(pathname: string): { service: LiveService; targetPath: string } | null {
    let best: LiveService | null = null;
    for (const svc of this.services.values()) {
      if (!svc.spec.enabled) continue;
      const prefix = svc.routePrefix;
      if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
        if (!best || prefix.length > best.routePrefix.length) best = svc;
      }
    }
    if (!best) return null;
    const rest = best.spec.stripPrefix !== false
      ? pathname.slice(best.routePrefix.length) || "/"
      : pathname;
    return { service: best, targetPath: rest.startsWith("/") ? rest : `/${rest}` };
  }

  /** 通用不断流 HTTP/SSE 负载均衡反代：轮询健康副本，遇连接失败或 502/503 自动切备。 */
  async proxyHttp(req: Request, pathname: string, search = ""): Promise<Response | null> {
    const matched = this.matchRoute(pathname);
    if (!matched) return null;
    const { service, targetPath } = matched;

    let ready = service.replicas.filter((r) => r.state === "ready");
    if (ready.length === 0) {
      await this.probeService(service);
      ready = service.replicas.filter((r) => r.state === "ready");
    }
    if (ready.length === 0) {
      service.stats.errors += 1;
      return Response.json(
        { error: `服务 ${service.spec.name} 暂无就绪副本（总副本 ${service.replicas.length}）` },
        { status: 503 },
      );
    }

    const startIdx = service.rrCursor % ready.length;
    service.rrCursor = (service.rrCursor + 1) % 1_000_000;
    const ordered = [...ready.slice(startIdx), ...ready.slice(0, startIdx)];

    // 仅在需要重试切备时读取一次请求体（GET/HEAD 无 body）
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const bodyBuf = hasBody ? await req.arrayBuffer() : undefined;
    const forwardHeaders = new Headers(req.headers);
    forwardHeaders.delete("host");
    forwardHeaders.delete("connection");

    const t0 = Date.now();
    let lastErr = "upstream unavailable";

    for (let i = 0; i < ordered.length; i += 1) {
      const replica = ordered[i]!;
      try {
        const upstream = await fetch(`${replica.endpoint}${targetPath}${search}`, {
          method: req.method,
          headers: forwardHeaders,
          body: bodyBuf,
          redirect: "manual",
          signal: req.signal,
        });
        if ((upstream.status === 502 || upstream.status === 503) && i + 1 < ordered.length) {
          replica.state = "unhealthy";
          service.stats.failovers += 1;
          lastErr = `replica ${replica.id} HTTP ${upstream.status}`;
          continue;
        }
        const latencyMs = Date.now() - t0;
        service.stats.requests += 1;
        service.stats.lastLatencyMs = latencyMs;
        service.stats.totalLatencyMs += latencyMs;
        const respHeaders = new Headers(upstream.headers);
        respHeaders.set("x-mos-service", service.spec.name);
        respHeaders.set("x-mos-replica", replica.id);
        respHeaders.set("x-mos-latency-ms", String(latencyMs));
        return new Response(upstream.body, { status: upstream.status, headers: respHeaders });
      } catch (err) {
        replica.state = "unhealthy";
        if (i + 1 < ordered.length) service.stats.failovers += 1;
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    service.stats.errors += 1;
    return Response.json({ error: `服务 ${service.spec.name} 全部副本不可用：${lastErr}` }, { status: 502 });
  }

  viewOf(name: string): ReplicaServiceView | null {
    const live = this.services.get(name);
    if (!live) return null;
    const ready = live.replicas.filter((r) => r.state === "ready").length;
    const total = live.replicas.length;
    const anyError = live.replicas.some((r) => r.state === "error");
    const phase: ReplicaServiceView["phase"] = !live.spec.enabled || total === 0
      ? "stopped"
      : ready === total
        ? "ready"
        : ready > 0
          ? "degraded"
          : anyError
            ? "error"
            : "starting";
    return {
      spec: live.spec,
      routePrefix: live.routePrefix,
      readyReplicas: ready,
      totalReplicas: total,
      phase,
      replicas: live.replicas.map((r) => ({
        id: r.id,
        index: r.index,
        endpoint: r.endpoint,
        port: r.port,
        pid: r.proc?.pid ?? null,
        state: r.state,
        consecutiveFails: r.consecutiveFails,
        restarts: r.restarts,
        startedAt: r.startedAt,
        lastReadyAt: r.lastReadyAt,
        lastError: r.lastError,
        logs: [...r.logs],
      })),
      ...((live.artifactDir || live.stateDir)
        ? {
            storage: {
              ...(live.artifactDir ? { artifactDir: live.artifactDir, artifactSha256: live.artifactSha256, artifactCached: live.artifactCached } : {}),
              ...(live.stateDir ? {
                stateDir: live.stateDir,
                stateRestored: live.stateRestored,
                lastStateSyncAt: live.lastStateSyncAt ?? null,
                stateSyncCount: live.stateSyncCount,
                lastStateError: live.lastStateError ?? null,
              } : {}),
            },
          }
        : {}),
      stats: {
        requests: live.stats.requests,
        errors: live.stats.errors,
        failovers: live.stats.failovers,
        lastLatencyMs: live.stats.lastLatencyMs,
        avgLatencyMs: live.stats.requests > 0 ? Math.round(live.stats.totalLatencyMs / live.stats.requests) : null,
      },
    };
  }

  listViews(): ReplicaServiceView[] {
    return [...this.services.keys()].sort().map((n) => this.viewOf(n)!).filter(Boolean);
  }
}
