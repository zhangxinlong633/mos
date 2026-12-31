/**
 * Matrix-OS 在线模型部署与对外 OpenAI 兼容 API 路由引擎：
 * - 支持 mlx-lm（含 LoRA adapterPath）、llama-server、vllm、ollama、custom、builtin-echo；
 * - 支持从 S3DFS 自动拉取模型权重并本地持久化缓存、本机目录直挂、或集群远程 URL 转发；
 * - 托管真实子进程生命周期（端口分配、/v1/models 或 /health 就绪探针、崩溃退避重启、日志环缓冲、优雅停机）；
 * - 提供标准 OpenAI 协议路由（/v1/models、/v1/chat/completions、/v1/completions、/v1/embeddings），
 *   支持多副本轮询、故障自动切备、SSE 流式透传以及请求/延迟/Token 统计。
 */
import { createHash } from "node:crypto";
import { mkdir, rename, stat } from "node:fs/promises";
import path from "node:path";
import type { Resources } from "./resources.ts";

export type ModelEngine = "mlx-lm" | "llama-server" | "vllm" | "ollama" | "custom" | "builtin-echo";

export type ModelSourceKind = "local" | "s3dfs" | "hf" | "ollama" | "url";

export type ModelSource = {
  kind: ModelSourceKind;
  /** 本地目录/文件路径、S3DFS 对象键、HuggingFace repo、Ollama 模型名、或外部上游 URL（如 http://10.0.181.191:18100） */
  ref: string;
  /** source.kind === "s3dfs" 时的桶名，默认 files */
  bucket?: string;
};

export type ModelDeploymentSpec = {
  name: string;
  namespace: string;
  engine: ModelEngine;
  source: ModelSource;
  /** 可选 LoRA 适配器目录（例如 mlx-lm --adapter-path） */
  adapterPath?: string;
  replicas: number;
  resources?: Resources;
  ctxSize?: number;
  maxTokens?: number;
  extraArgs?: string[];
  /** engine === "custom" 时的启动命令，支持 {PORT}、{HOST}、{MODEL_PATH}、{MODEL_NAME} 占位符 */
  command?: string[];
  healthPath?: string;
  /** 发往上游推理服务时覆盖 body.model（某些引擎要求精确本地路径或上游模型名） */
  upstreamModel?: string;
  /** 是否允许通过外部 /v1/* OpenAI 接口访问，默认 true */
  publicApi: boolean;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ReplicaPhase = "starting" | "ready" | "unhealthy" | "stopped" | "error";

export type ModelReplicaStatus = {
  id: string;
  index: number;
  endpoint: string;
  port: number | null;
  pid: number | null;
  phase: ReplicaPhase;
  restarts: number;
  startedAt: string;
  lastReadyAt: string | null;
  lastError: string | null;
  logs: string[];
};

export type ModelRuntimeStats = {
  requests: number;
  errors: number;
  promptTokens: number;
  completionTokens: number;
  lastLatencyMs: number | null;
  avgLatencyMs: number | null;
};

export type ModelStatusView = {
  spec: ModelDeploymentSpec;
  readyReplicas: number;
  totalReplicas: number;
  phase: "ready" | "starting" | "degraded" | "stopped" | "error";
  replicas: ModelReplicaStatus[];
  stats: ModelRuntimeStats;
};

export function cleanModelName(raw: string): string {
  const name = raw.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,95}$/.test(name) || name.includes("..")) {
    throw new Error("模型名称不合法（允许字母数字和 . _ : / -，长度 1-96）");
  }
  return name;
}

export function defaultHealthPath(engine: ModelEngine): string {
  if (engine === "llama-server" || engine === "builtin-echo") return "/health";
  return "/v1/models";
}

function resolveBinary(candidates: string[]): string {
  for (const bin of candidates) {
    if (bin.startsWith("/")) {
      if (Bun.file(bin).size >= 0) {
        try {
          if (Bun.which(bin)) return bin;
        } catch {
          // continue
        }
      }
    } else {
      const found = Bun.which(bin);
      if (found) return found;
    }
  }
  return candidates[0]!;
}

/** 按引擎类型构造真实子进程命令行，严格使用数组 exec，禁止 shell 拼接注入。 */
export function buildEngineCommand(
  spec: ModelDeploymentSpec,
  opts: { root: string; host: string; port: number; resolvedModelPath: string },
): string[] {
  const extra = (spec.extraArgs ?? []).map((x) => x.trim()).filter(Boolean);
  switch (spec.engine) {
    case "mlx-lm": {
      const bin = resolveBinary(["mlx_lm.server", "/opt/homebrew/bin/mlx_lm.server", "/usr/local/bin/mlx_lm.server"]);
      const cmd = [bin, "--model", opts.resolvedModelPath, "--host", opts.host, "--port", String(opts.port)];
      if (spec.adapterPath?.trim()) cmd.push("--adapter-path", spec.adapterPath.trim());
      if (spec.maxTokens && spec.maxTokens > 0) cmd.push("--max-tokens", String(Math.round(spec.maxTokens)));
      return [...cmd, ...extra];
    }
    case "llama-server": {
      const bin = resolveBinary(["llama-server", "/opt/homebrew/bin/llama-server", "/usr/local/bin/llama-server"]);
      const cmd = [bin, "-m", opts.resolvedModelPath, "--host", opts.host, "--port", String(opts.port)];
      if (spec.ctxSize && spec.ctxSize > 0) cmd.push("--ctx-size", String(Math.round(spec.ctxSize)));
      return [...cmd, ...extra];
    }
    case "vllm": {
      const bin = resolveBinary(["vllm", "/usr/local/bin/vllm"]);
      const cmd = [
        bin, "serve", opts.resolvedModelPath,
        "--host", opts.host,
        "--port", String(opts.port),
        "--served-model-name", spec.name,
      ];
      if (spec.ctxSize && spec.ctxSize > 0) cmd.push("--max-model-len", String(Math.round(spec.ctxSize)));
      return [...cmd, ...extra];
    }
    case "ollama": {
      const bin = resolveBinary(["ollama", "/opt/homebrew/bin/ollama", "/usr/local/bin/ollama"]);
      return [bin, "serve", ...extra];
    }
    case "builtin-echo": {
      const bunBin = process.execPath || "bun";
      return [
        bunBin,
        path.join(opts.root, "scripts/mos-model-echo.ts"),
        "--host", opts.host,
        "--port", String(opts.port),
        "--model", spec.name,
        ...extra,
      ];
    }
    case "custom": {
      if (!spec.command?.length) throw new Error("custom 引擎必须提供 command 数组");
      return spec.command.map((part) =>
        part
          .replaceAll("{PORT}", String(opts.port))
          .replaceAll("{HOST}", opts.host)
          .replaceAll("{MODEL_PATH}", opts.resolvedModelPath)
          .replaceAll("{MODEL_NAME}", spec.name),
      );
    }
  }
}

export type WeightDownloader = (bucket: string, key: string) => Promise<Uint8Array>;

/** 若模型权重存放在 S3DFS，自动下载至本地持久化缓存目录（同内容不重复下载）。 */
export async function resolveModelWeight(
  source: ModelSource,
  cacheDir: string,
  downloadS3?: WeightDownloader,
): Promise<string> {
  if (source.kind === "s3dfs") {
    if (!downloadS3) throw new Error("缺少 S3DFS 下载器，无法拉取模型权重");
    const bucket = source.bucket?.trim() || "files";
    const key = source.ref.trim();
    if (!key) throw new Error("S3DFS 模型键不能为空");
    const digest = createHash("sha256").update(`${bucket}/${key}`).digest("hex").slice(0, 16);
    const base = path.basename(key).replace(/[^a-zA-Z0-9._-]/g, "_") || "model.bin";
    const dir = path.join(cacheDir, digest);
    const dest = path.join(dir, base);
    try {
      const st = await stat(dest);
      if (st.isFile() && st.size > 0) return dest;
    } catch {
      // cache miss
    }
    await mkdir(dir, { recursive: true });
    const bytes = await downloadS3(bucket, key);
    const tmp = `${dest}.tmp.${process.pid}.${Date.now()}`;
    await Bun.write(tmp, bytes);
    await rename(tmp, dest);
    return dest;
  }
  return source.ref.trim();
}

type ManagedReplica = {
  id: string;
  index: number;
  endpoint: string;
  port: number | null;
  proc: ReturnType<typeof Bun.spawn> | null;
  phase: ReplicaPhase;
  restarts: number;
  startedAt: string;
  lastReadyAt: string | null;
  lastError: string | null;
  logs: string[];
  stopping: boolean;
  restartTimer: ReturnType<typeof setTimeout> | null;
};

type ManagedDeployment = {
  spec: ModelDeploymentSpec;
  replicas: ManagedReplica[];
  rrCursor: number;
  stats: ModelRuntimeStats & { totalLatencyMs: number };
};

function pushLogLine(buf: string[], raw: string) {
  for (const line of raw.split(/\r?\n/)) {
    const clean = line.trimEnd();
    if (!clean) continue;
    buf.push(clean.slice(0, 500));
    if (buf.length > 80) buf.shift();
  }
}

async function pipeLogs(stream: ReadableStream<Uint8Array> | number | null | undefined, buf: string[]) {
  if (!stream || typeof stream === "number") return;
  const reader = stream.getReader();
  const dec = new TextDecoder();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) pushLogLine(buf, dec.decode(value, { stream: true }));
    }
  } catch {
    // stream closed
  }
}

/** 真实模型进程管理器 + OpenAI 协议负载均衡路由器。 */
export class ModelProcessManager {
  private deployments = new Map<string, ManagedDeployment>();
  private usedPorts = new Set<number>();
  private nextPort: number;
  private probeTimer: ReturnType<typeof setInterval> | null = null;
  private host: string;
  private cacheDir: string;

  constructor(
    private opts: {
      root: string;
      basePort?: number;
      host?: string;
      cacheDir?: string;
      downloadS3?: WeightDownloader;
      probeIntervalMs?: number;
    },
  ) {
    this.nextPort = opts.basePort ?? 18100;
    this.host = opts.host ?? "127.0.0.1";
    this.cacheDir = opts.cacheDir ?? path.join(opts.root, "var/model-cache");
    const interval = opts.probeIntervalMs ?? 5000;
    if (interval > 0) {
      this.probeTimer = setInterval(() => void this.probeAll(), interval);
      this.probeTimer.unref?.();
    }
  }

  private allocPort(): number {
    for (let i = 0; i < 500; i += 1) {
      const p = this.nextPort;
      this.nextPort = p >= 18999 ? 18100 : p + 1;
      if (!this.usedPorts.has(p)) {
        this.usedPorts.add(p);
        return p;
      }
    }
    throw new Error("模型服务端口池已耗尽");
  }

  private releasePort(port: number | null) {
    if (port !== null) this.usedPorts.delete(port);
  }

  async deploy(spec: ModelDeploymentSpec): Promise<ModelStatusView> {
    await this.stopModel(spec.name);
    const dep: ManagedDeployment = {
      spec: { ...spec },
      replicas: [],
      rrCursor: 0,
      stats: { requests: 0, errors: 0, promptTokens: 0, completionTokens: 0, lastLatencyMs: null, avgLatencyMs: null, totalLatencyMs: 0 },
    };
    this.deployments.set(spec.name, dep);

    if (!spec.enabled || spec.replicas <= 0) {
      return this.statusOf(spec.name)!;
    }

    // 远程 URL 模式：直连已运行的外部/集群节点推理端点（支持逗号分隔多端点负载均衡）
    if (spec.source.kind === "url") {
      const urls = spec.source.ref.split(/[,\n]/).map((u) => u.trim().replace(/\/+$/, "")).filter(Boolean);
      urls.forEach((endpoint, index) => {
        dep.replicas.push({
          id: `${spec.name}-ext-${index}`,
          index,
          endpoint,
          port: null,
          proc: null,
          phase: "starting",
          restarts: 0,
          startedAt: new Date().toISOString(),
          lastReadyAt: null,
          lastError: null,
          logs: [`external upstream ${endpoint}`],
          stopping: false,
          restartTimer: null,
        });
      });
      await this.probeDeployment(dep);
      return this.statusOf(spec.name)!;
    }

    // 本地托管进程模式：先解析/缓存模型权重，再逐副本拉起真实进程
    const resolvedModelPath = await resolveModelWeight(spec.source, this.cacheDir, this.opts.downloadS3);
    const count = Math.max(1, Math.min(8, Math.round(spec.replicas)));
    for (let i = 0; i < count; i += 1) {
      const port = this.allocPort();
      const replica: ManagedReplica = {
        id: `${spec.name}-r${i}`,
        index: i,
        endpoint: `http://${this.host}:${port}`,
        port,
        proc: null,
        phase: "starting",
        restarts: 0,
        startedAt: new Date().toISOString(),
        lastReadyAt: null,
        lastError: null,
        logs: [],
        stopping: false,
        restartTimer: null,
      };
      dep.replicas.push(replica);
      this.spawnReplica(dep, replica, resolvedModelPath);
    }

    // 短暂等待一次快速探活（轻量服务如 builtin-echo 毫秒级就绪，大模型后台持续探活）
    await this.waitBrieflyForReady(dep, 800);
    return this.statusOf(spec.name)!;
  }

  private spawnReplica(dep: ManagedDeployment, replica: ManagedReplica, resolvedModelPath: string) {
    if (replica.stopping || replica.port === null) return;
    let cmd: string[];
    try {
      cmd = buildEngineCommand(dep.spec, {
        root: this.opts.root,
        host: this.host,
        port: replica.port,
        resolvedModelPath,
      });
    } catch (err) {
      replica.phase = "error";
      replica.lastError = err instanceof Error ? err.message : String(err);
      return;
    }

    pushLogLine(replica.logs, `[mos] spawn: ${cmd.join(" ")}`);
    const env: Record<string, string | undefined> = { ...process.env };
    if (dep.spec.engine === "ollama") {
      env.OLLAMA_HOST = `${this.host}:${replica.port}`;
    }

    try {
      const proc = Bun.spawn(cmd, {
        cwd: this.opts.root,
        env,
        stdout: "pipe",
        stderr: "pipe",
      });
      replica.proc = proc;
      replica.phase = "starting";
      replica.startedAt = new Date().toISOString();
      void pipeLogs(proc.stdout, replica.logs);
      void pipeLogs(proc.stderr, replica.logs);

      void proc.exited.then((code) => {
        replica.proc = null;
        if (replica.stopping) {
          replica.phase = "stopped";
          return;
        }
        replica.phase = "error";
        replica.lastError = `进程异常退出 (exitCode=${code})`;
        pushLogLine(replica.logs, `[mos] exited with code ${code}`);
        if (replica.restarts < 5) {
          replica.restarts += 1;
          const delayMs = Math.min(15_000, 1000 * 2 ** (replica.restarts - 1));
          replica.restartTimer = setTimeout(() => {
            replica.restartTimer = null;
            this.spawnReplica(dep, replica, resolvedModelPath);
          }, delayMs);
          replica.restartTimer.unref?.();
        }
      });
    } catch (err) {
      replica.phase = "error";
      replica.lastError = err instanceof Error ? err.message : String(err);
      pushLogLine(replica.logs, `[mos] spawn failed: ${replica.lastError}`);
    }
  }

  private async waitBrieflyForReady(dep: ManagedDeployment, maxMs: number) {
    const deadline = Date.now() + maxMs;
    while (Date.now() < deadline) {
      await this.probeDeployment(dep);
      if (dep.replicas.some((r) => r.phase === "ready")) return;
      await Bun.sleep(120);
    }
  }

  async probeAll(): Promise<void> {
    await Promise.all([...this.deployments.values()].map((dep) => this.probeDeployment(dep)));
  }

  async probeDeployment(dep: ManagedDeployment): Promise<void> {
    const healthPath = dep.spec.healthPath?.trim() || defaultHealthPath(dep.spec.engine);
    await Promise.all(
      dep.replicas.map(async (replica) => {
        if (replica.stopping || replica.phase === "stopped") return;
        if (dep.spec.source.kind !== "url" && !replica.proc) return;
        try {
          const res = await fetch(`${replica.endpoint}${healthPath}`, {
            method: "GET",
            signal: AbortSignal.timeout(2500),
          });
          if (res.ok) {
            replica.phase = "ready";
            replica.lastReadyAt = new Date().toISOString();
            replica.lastError = null;
          } else if (replica.phase === "ready") {
            replica.phase = "unhealthy";
            replica.lastError = `health HTTP ${res.status}`;
          }
        } catch (err) {
          if (replica.phase === "ready") {
            replica.phase = "unhealthy";
            replica.lastError = err instanceof Error ? err.message : "probe failed";
          }
        }
      }),
    );
  }

  async stopModel(name: string): Promise<void> {
    const dep = this.deployments.get(name);
    if (!dep) return;
    this.deployments.delete(name);
    await Promise.all(
      dep.replicas.map(async (replica) => {
        replica.stopping = true;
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
            // already dead
          }
        }
        replica.phase = "stopped";
        this.releasePort(replica.port);
      }),
    );
  }

  async stopAll(): Promise<void> {
    if (this.probeTimer) {
      clearInterval(this.probeTimer);
      this.probeTimer = null;
    }
    await Promise.all([...this.deployments.keys()].map((name) => this.stopModel(name)));
  }

  statusOf(name: string): ModelStatusView | null {
    const dep = this.deployments.get(name);
    if (!dep) return null;
    const ready = dep.replicas.filter((r) => r.phase === "ready").length;
    const total = dep.replicas.length;
    const anyError = dep.replicas.some((r) => r.phase === "error");
    const phase: ModelStatusView["phase"] = !dep.spec.enabled || total === 0
      ? "stopped"
      : ready === total
        ? "ready"
        : ready > 0
          ? "degraded"
          : anyError
            ? "error"
            : "starting";
    return {
      spec: dep.spec,
      readyReplicas: ready,
      totalReplicas: total,
      phase,
      replicas: dep.replicas.map((r) => ({
        id: r.id,
        index: r.index,
        endpoint: r.endpoint,
        port: r.port,
        pid: r.proc?.pid ?? null,
        phase: r.phase,
        restarts: r.restarts,
        startedAt: r.startedAt,
        lastReadyAt: r.lastReadyAt,
        lastError: r.lastError,
        logs: [...r.logs],
      })),
      stats: {
        requests: dep.stats.requests,
        errors: dep.stats.errors,
        promptTokens: dep.stats.promptTokens,
        completionTokens: dep.stats.completionTokens,
        lastLatencyMs: dep.stats.lastLatencyMs,
        avgLatencyMs: dep.stats.requests > 0 ? Math.round(dep.stats.totalLatencyMs / dep.stats.requests) : null,
      },
    };
  }

  listStatuses(): ModelStatusView[] {
    return [...this.deployments.keys()]
      .sort()
      .map((name) => this.statusOf(name)!)
      .filter(Boolean);
  }

  /** 生成 OpenAI 标准 GET /v1/models 响应体。 */
  openAiModelsPayload(allowedModels?: string[] | null) {
    const allowAll = !allowedModels || allowedModels.includes("*");
    const allowSet = new Set(allowedModels ?? []);
    const list = this.listStatuses().filter((m) => m.spec.publicApi && m.spec.enabled && (allowAll || allowSet.has(m.spec.name)));
    return {
      object: "list",
      data: list.map((m) => ({
        id: m.spec.name,
        object: "model",
        created: Math.floor(Date.parse(m.spec.createdAt) / 1000) || Math.floor(Date.now() / 1000),
        owned_by: `mos:${m.spec.namespace}`,
        mos: {
          engine: m.spec.engine,
          phase: m.phase,
          readyReplicas: m.readyReplicas,
          totalReplicas: m.totalReplicas,
        },
      })),
    };
  }

  /** OpenAI 兼容多副本负载均衡与自动故障切换推理代理（支持 JSON 与 SSE 流式透传）。 */
  async proxyInference(
    subpath: "/v1/chat/completions" | "/v1/completions" | "/v1/embeddings",
    body: Record<string, unknown>,
    opts: { signal?: AbortSignal } = {},
  ): Promise<Response> {
    const requestedModel = typeof body.model === "string" ? body.model.trim() : "";
    if (!requestedModel) {
      return Response.json({ error: { message: "缺少 model 字段", type: "invalid_request_error" } }, { status: 400 });
    }
    const dep = this.deployments.get(requestedModel);
    if (!dep || !dep.spec.enabled || !dep.spec.publicApi) {
      return Response.json({ error: { message: `模型 ${requestedModel} 未部署或未对外开放`, type: "invalid_request_error", code: "model_not_found" } }, { status: 404 });
    }

    // 若尚未探测就绪，立即即时探活一次（避免刚启动 1 秒内误报 503）
    let ready = dep.replicas.filter((r) => r.phase === "ready");
    if (ready.length === 0) {
      await this.probeDeployment(dep);
      ready = dep.replicas.filter((r) => r.phase === "ready");
    }
    if (ready.length === 0) {
      dep.stats.errors += 1;
      return Response.json(
        { error: { message: `模型 ${requestedModel} 正在加载或暂无就绪副本（当前 ${dep.replicas.length} 个副本）`, type: "server_error" } },
        { status: 503 },
      );
    }

    const startIdx = dep.rrCursor % ready.length;
    dep.rrCursor = (dep.rrCursor + 1) % 1_000_000;
    const ordered = [...ready.slice(startIdx), ...ready.slice(0, startIdx)];
    const forwardBody = { ...body };
    if (dep.spec.upstreamModel?.trim()) {
      forwardBody.model = dep.spec.upstreamModel.trim();
    } else if (dep.spec.engine === "mlx-lm") {
      forwardBody.model = dep.spec.source.ref.trim();
    }
    const payloadStr = JSON.stringify(forwardBody);
    const t0 = Date.now();
    let lastErr = "upstream unavailable";

    for (const replica of ordered) {
      try {
        const upstream = await fetch(`${replica.endpoint}${subpath}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: payloadStr,
          signal: opts.signal ?? AbortSignal.timeout(180_000),
        });
        if (upstream.status === 502 || upstream.status === 503) {
          replica.phase = "unhealthy";
          lastErr = `replica ${replica.id} HTTP ${upstream.status}`;
          continue;
        }
        const latencyMs = Date.now() - t0;
        dep.stats.requests += 1;
        dep.stats.lastLatencyMs = latencyMs;
        dep.stats.totalLatencyMs += latencyMs;

        const ctype = upstream.headers.get("content-type") || "application/json; charset=utf-8";
        if (ctype.includes("text/event-stream")) {
          return new Response(upstream.body, {
            status: upstream.status,
            headers: {
              "content-type": "text/event-stream; charset=utf-8",
              "cache-control": "no-cache",
              "x-mos-model": dep.spec.name,
              "x-mos-replica": replica.id,
            },
          });
        }

        const text = await upstream.text();
        try {
          const parsed = JSON.parse(text) as {
            model?: string;
            usage?: { prompt_tokens?: number; completion_tokens?: number };
          };
          if (parsed && typeof parsed === "object") {
            if (typeof parsed.usage?.prompt_tokens === "number") dep.stats.promptTokens += parsed.usage.prompt_tokens;
            if (typeof parsed.usage?.completion_tokens === "number") dep.stats.completionTokens += parsed.usage.completion_tokens;
            // 对外统一回显 Mos 逻辑模型名
            if (parsed.model) parsed.model = dep.spec.name;
            return new Response(JSON.stringify(parsed), {
              status: upstream.status,
              headers: {
                "content-type": "application/json; charset=utf-8",
                "x-mos-model": dep.spec.name,
                "x-mos-replica": replica.id,
                "x-mos-latency-ms": String(latencyMs),
              },
            });
          }
        } catch {
          // non-JSON passthrough
        }
        return new Response(text, {
          status: upstream.status,
          headers: { "content-type": ctype, "x-mos-model": dep.spec.name, "x-mos-replica": replica.id },
        });
      } catch (err) {
        replica.phase = "unhealthy";
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    dep.stats.errors += 1;
    return Response.json({ error: { message: `所有模型副本调用失败：${lastErr}`, type: "server_error" } }, { status: 502 });
  }
}
