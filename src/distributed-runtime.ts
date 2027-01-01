/**
 * 跨物理机分布式多副本常驻服务协同层（DistributedRuntimeCoordinator）：
 * 1. 全局分派（planClusterAssignments）：按在线节点、资源/污点约束与物理区（zone）反亲和，
 *    将全局声明的 replicas: N 均匀分配到多台物理机，同时最小化健康副本抖动；
 * 2. 本机认领执行（syncOnce）：每台节点只拉起分配给本机（selfNodeId）的那几份真实子进程，
 *    并将本机就绪端点（http://<advertiseHost>:<port>）以带 TTL 租约的形式注册回分布式 KV；
 * 3. 全局不断流路由（proxyClusterHttp）：任意 Gateway 读取全集群未过期健康端点做跨机轮询负载均衡，
 *    遇单机断电/502/503 毫秒级切备到其他存活物理机，同时协同循环几秒内自动在存活机补齐缺失副本。
 */
import type { ModelKvAdapter } from "./model-store.ts";
import { fits, type Node, type Program } from "./place.ts";
import {
  normalizeRoutePrefix,
  ReplicaRuntime,
  type ReplicaServiceSpec,
  type ReplicaServiceView,
  type ReplicaState,
} from "./replica-runtime.ts";
import { listRuntimeSpecs } from "./replica-store.ts";

export type ClusterAssignment = {
  service: string;
  totalDesired: number;
  /** nodeId -> 该物理机应在本机拉起的副本数量 */
  byNode: Record<string, number>;
  /** nodeId -> 物理区/舱段（zone） */
  nodeZones: Record<string, string>;
  updatedAt: string;
};

export type PublishedEndpoint = {
  id: string;
  nodeId: string;
  zone?: string;
  url: string;
  port: number | null;
  state: ReplicaState;
};

export type NodeEndpointLease = {
  service: string;
  nodeId: string;
  zone?: string;
  endpoints: PublishedEndpoint[];
  updatedAt: string;
  ttlMs: number;
};

export type ClusterServiceView = {
  spec: ReplicaServiceSpec;
  routePrefix: string;
  desiredReplicas: number;
  clusterReadyReplicas: number;
  clusterTotalReplicas: number;
  phase: "ready" | "starting" | "degraded" | "stopped" | "error";
  assignment: ClusterAssignment;
  endpoints: PublishedEndpoint[];
  localView: ReplicaServiceView | null;
  stats: {
    requests: number;
    errors: number;
    failovers: number;
    lastLatencyMs: number | null;
    avgLatencyMs: number | null;
  };
};

const ASSIGN_PREFIX = "runtime/assign/";
const ENDPOINT_PREFIX = "runtime/endpoints/";

function assignKey(service: string): string {
  return `${ASSIGN_PREFIX}${encodeURIComponent(service)}`;
}

function endpointPrefixOf(service: string): string {
  return `${ENDPOINT_PREFIX}${encodeURIComponent(service)}/`;
}

function endpointKey(service: string, nodeId: string): string {
  return `${endpointPrefixOf(service)}${encodeURIComponent(nodeId)}`;
}

function serviceProgramOf(spec: ReplicaServiceSpec): Program {
  return {
    name: spec.name,
    os: "any",
    arch: "any",
    runtimeProfile: "service",
    ...(spec.resources ? { resources: spec.resources } : {}),
  };
}

/**
 * 跨物理机副本分派算法：
 * - 严格按 fits() 过滤可用物理机（遵守资源与硬污点约束）；
 * - 优先保留在线老节点的既有副本（避免无谓迁移），同时对新加入节点平滑均衡；
 * - 每次补齐副本时优先选择承载总副本最少的物理区（zone），同区内选副本最少的节点。
 */
export function planClusterAssignments(
  spec: ReplicaServiceSpec,
  onlineNodes: Node[],
  previous?: ClusterAssignment | null,
  fallbackSelf?: { nodeId: string; zone?: string },
): ClusterAssignment {
  const nowIso = new Date().toISOString();
  const desired = spec.enabled ? Math.max(0, Math.min(256, Math.round(spec.replicas))) : 0;
  const prog = serviceProgramOf(spec);
  let eligible = onlineNodes.filter((n) => fits(prog, n));

  // 单机离线/开发模式无 stardust 工人心跳时，优雅回退至本机节点承载
  if (eligible.length === 0 && fallbackSelf && desired > 0) {
    eligible = [{
      id: fallbackSelf.nodeId,
      os: "linux",
      arch: "amd64",
      wasm: false,
      ...(fallbackSelf.zone ? { zone: fallbackSelf.zone } : {}),
    }];
  }

  const byNode: Record<string, number> = {};
  const nodeZones: Record<string, string> = {};
  for (const n of eligible) {
    byNode[n.id] = 0;
    nodeZones[n.id] = n.zone || "default";
  }

  if (desired === 0 || eligible.length === 0) {
    return { service: spec.name, totalDesired: desired, byNode: {}, nodeZones: {}, updatedAt: nowIso };
  }

  // 1. 继承仍在籍健康节点的旧分配，并按新集群规模设定每机软上限以支持节点回归平滑再均衡
  const softCap = Math.ceil(desired / eligible.length);
  let assigned = 0;
  if (previous?.byNode) {
    for (const n of eligible) {
      const prevCount = Math.max(0, Math.floor(previous.byNode[n.id] ?? 0));
      const keep = Math.min(prevCount, softCap, desired - assigned);
      if (keep > 0) {
        byNode[n.id] = keep;
        assigned += keep;
      }
    }
  }

  // 2. 缺额补齐：逐个选择“所在 zone 总副本最少 → 本机副本最少 → 空闲槽位最多 → ID 字典序”
  const zoneTotal = (z: string) => {
    let sum = 0;
    for (const n of eligible) {
      if ((n.zone || "default") === z) sum += byNode[n.id] ?? 0;
    }
    return sum;
  };
  const freeSlots = (n: Node) => Math.max(0, (n.load?.slots ?? 4) - (n.load?.active ?? 0));

  while (assigned < desired) {
    const sorted = [...eligible].sort((a, b) => {
      const za = zoneTotal(a.zone || "default");
      const zb = zoneTotal(b.zone || "default");
      if (za !== zb) return za - zb;
      const ca = byNode[a.id] ?? 0;
      const cb = byNode[b.id] ?? 0;
      if (ca !== cb) return ca - cb;
      const fa = freeSlots(a);
      const fb = freeSlots(b);
      if (fa !== fb) return fb - fa;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    const pick = sorted[0]!;
    byNode[pick.id] = (byNode[pick.id] ?? 0) + 1;
    assigned += 1;
  }

  // 去掉数量为 0 的键，保持分配表紧凑清晰
  const compact: Record<string, number> = {};
  const compactZones: Record<string, string> = {};
  for (const [id, count] of Object.entries(byNode)) {
    if (count > 0) {
      compact[id] = count;
      compactZones[id] = nodeZones[id] ?? "default";
    }
  }
  return {
    service: spec.name,
    totalDesired: desired,
    byNode: compact,
    nodeZones: compactZones,
    updatedAt: nowIso,
  };
}

function sameAssignment(a: ClusterAssignment | null, b: ClusterAssignment): boolean {
  if (!a) return false;
  if (a.totalDesired !== b.totalDesired) return false;
  const keysA = Object.keys(a.byNode).sort();
  const keysB = Object.keys(b.byNode).sort();
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k, i) => k === keysB[i] && a.byNode[k] === b.byNode[k]);
}

export type DistributedCoordinatorOpts = {
  kv: ModelKvAdapter;
  runtime: ReplicaRuntime;
  selfNodeId: string;
  advertiseHost: string;
  zone?: string;
  listOnlineNodes: () => Promise<Node[]>;
  syncIntervalMs?: number;
  leaseTtlMs?: number;
  endpointCacheMs?: number;
  now?: () => number;
};

type ProxyStats = {
  requests: number;
  errors: number;
  failovers: number;
  lastLatencyMs: number | null;
  totalLatencyMs: number;
};

/**
 * 节点级分布式运行协同器：
 * - 运行在集群每一台机器上（Gateway 或独立节点代理）；
 * - 周期读取全局服务声明，分派并认领本机副本，将健康端点写回共享 KV；
 * - 对 Gateway 提供跨多台物理机的透明负载均衡与故障毫秒切备代理。
 */
export class DistributedRuntimeCoordinator {
  private syncTimer: ReturnType<typeof setInterval> | null = null;
  private inflight = false;
  private stopped = false;
  private rrCursor = new Map<string, number>();
  private proxyStats = new Map<string, ProxyStats>();
  private routeCache: { at: number; specs: ReplicaServiceSpec[]; endpoints: Map<string, PublishedEndpoint[]> } | null = null;
  private leaseTtlMs: number;
  private endpointCacheMs: number;
  private nowFn: () => number;

  constructor(private opts: DistributedCoordinatorOpts) {
    this.leaseTtlMs = opts.leaseTtlMs ?? 30_000;
    this.endpointCacheMs = opts.endpointCacheMs ?? 1500;
    this.nowFn = opts.now ?? Date.now;
    const interval = opts.syncIntervalMs ?? 5000;
    if (interval > 0) {
      this.syncTimer = setInterval(() => void this.syncOnce(), interval);
      this.syncTimer.unref?.();
    }
  }

  invalidateCache() {
    this.routeCache = null;
  }

  /** 执行一轮完整的跨机分派 + 本机副本认领 + 端点租约续期。 */
  async syncOnce(): Promise<{ specsCount: number; localRunning: number; publishedEndpoints: number }> {
    if (this.inflight || this.stopped) {
      return { specsCount: 0, localRunning: 0, publishedEndpoints: 0 };
    }
    this.inflight = true;
    try {
      const specs = await listRuntimeSpecs(this.opts.kv);
      const specNames = new Set(specs.map((s) => s.name));
      // 空载时（既无全局常驻服务声明、本机也无残留副本）直接跳过工人列表查询，避免额外后端开销
      if (specs.length === 0 && this.opts.runtime.listViews().length === 0) {
        return { specsCount: 0, localRunning: 0, publishedEndpoints: 0 };
      }
      const onlineNodes = await this.opts.listOnlineNodes().catch(() => [] as Node[]);
      let localRunning = 0;
      let publishedEndpoints = 0;

      // 1. 清理已被删除服务的本机进程与端点租约
      for (const local of this.opts.runtime.listViews()) {
        if (!specNames.has(local.spec.name)) {
          await this.opts.runtime.remove(local.spec.name);
          await this.opts.kv.del(endpointKey(local.spec.name, this.opts.selfNodeId)).catch(() => {});
        }
      }

      // 2. 逐个服务计算分派表并认领属于本机的副本
      for (const spec of specs) {
        if (spec.upstreams?.length && !spec.command?.length) {
          // 外部静态上游模式：直接由本机 runtime 维护探活视图即可
          const existing = this.opts.runtime.viewOf(spec.name);
          if (!existing || JSON.stringify(existing.spec.upstreams ?? []) !== JSON.stringify(spec.upstreams)) {
            await this.opts.runtime.apply(spec);
          } else {
            await this.opts.runtime.probeAll();
          }
          continue;
        }

        const prevRaw = await this.opts.kv.get(assignKey(spec.name));
        let prevAssign: ClusterAssignment | null = null;
        if (prevRaw) {
          try {
            prevAssign = JSON.parse(prevRaw) as ClusterAssignment;
          } catch {
            prevAssign = null;
          }
        }
        const nextAssign = planClusterAssignments(spec, onlineNodes, prevAssign, {
          nodeId: this.opts.selfNodeId,
          zone: this.opts.zone,
        });
        if (!sameAssignment(prevAssign, nextAssign)) {
          await this.opts.kv.put(assignKey(spec.name), JSON.stringify(nextAssign));
        }

        const myTarget = nextAssign.byNode[this.opts.selfNodeId] ?? 0;
        const currentLocal = this.opts.runtime.viewOf(spec.name);

        if (myTarget > 0) {
          const localSpec: ReplicaServiceSpec = { ...spec, replicas: myTarget };
          if (!currentLocal || currentLocal.spec.replicas !== myTarget || JSON.stringify(currentLocal.spec.command ?? []) !== JSON.stringify(spec.command ?? [])) {
            await this.opts.runtime.apply(localSpec);
          } else {
            await this.opts.runtime.probeAll();
          }
          const view = this.opts.runtime.viewOf(spec.name);
          if (view) {
            localRunning += view.totalReplicas;
            const endpoints: PublishedEndpoint[] = view.replicas
              .filter((r) => r.port !== null && (r.state === "ready" || r.state === "starting"))
              .map((r) => ({
                id: `${this.opts.selfNodeId}:${r.id}`,
                nodeId: this.opts.selfNodeId,
                zone: this.opts.zone,
                url: `http://${this.opts.advertiseHost}:${r.port}`,
                port: r.port,
                state: r.state,
              }));
            const lease: NodeEndpointLease = {
              service: spec.name,
              nodeId: this.opts.selfNodeId,
              zone: this.opts.zone,
              endpoints,
              updatedAt: new Date(this.nowFn()).toISOString(),
              ttlMs: this.leaseTtlMs,
            };
            await this.opts.kv.put(endpointKey(spec.name, this.opts.selfNodeId), JSON.stringify(lease));
            publishedEndpoints += endpoints.length;
          }
        } else {
          if (currentLocal) {
            await this.opts.runtime.remove(spec.name);
          }
          await this.opts.kv.del(endpointKey(spec.name, this.opts.selfNodeId)).catch(() => {});
        }
      }

      this.invalidateCache();
      return { specsCount: specs.length, localRunning, publishedEndpoints };
    } finally {
      this.inflight = false;
    }
  }

  /** 读取某服务在全集群所有在线物理机上未过期的健康端点。 */
  async resolveClusterEndpoints(service: string): Promise<PublishedEndpoint[]> {
    const keys = await this.opts.kv.scan(endpointPrefixOf(service));
    const rows = await Promise.all(keys.map((k) => this.opts.kv.get(k)));
    const now = this.nowFn();
    const out: PublishedEndpoint[] = [];
    for (const raw of rows) {
      if (!raw) continue;
      try {
        const lease = JSON.parse(raw) as NodeEndpointLease;
        const ts = Date.parse(lease.updatedAt);
        const ttl = lease.ttlMs || this.leaseTtlMs;
        if (!Number.isFinite(ts) || now - ts > ttl) continue;
        for (const ep of lease.endpoints ?? []) {
          if (ep.url) out.push(ep);
        }
      } catch {
        // skip bad lease
      }
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  private async loadRouteSnapshot() {
    const now = this.nowFn();
    if (this.routeCache && now - this.routeCache.at < this.endpointCacheMs) {
      return this.routeCache;
    }
    const specs = await listRuntimeSpecs(this.opts.kv);
    const endpoints = new Map<string, PublishedEndpoint[]>();
    await Promise.all(
      specs.map(async (s) => {
        if (s.upstreams?.length && !s.command?.length) {
          const local = this.opts.runtime.viewOf(s.name);
          const eps: PublishedEndpoint[] = (local?.replicas ?? []).map((r) => ({
            id: r.id,
            nodeId: "external",
            url: r.endpoint,
            port: r.port,
            state: r.state,
          }));
          endpoints.set(s.name, eps);
        } else {
          endpoints.set(s.name, await this.resolveClusterEndpoints(s.name));
        }
      }),
    );
    this.routeCache = { at: now, specs, endpoints };
    return this.routeCache;
  }

  async matchClusterRoute(pathname: string): Promise<{ spec: ReplicaServiceSpec; routePrefix: string; targetPath: string; endpoints: PublishedEndpoint[] } | null> {
    const snap = await this.loadRouteSnapshot();
    let best: { spec: ReplicaServiceSpec; prefix: string } | null = null;
    for (const spec of snap.specs) {
      if (!spec.enabled) continue;
      const prefix = normalizeRoutePrefix(spec.name, spec.routePrefix);
      if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
        if (!best || prefix.length > best.prefix.length) best = { spec, prefix };
      }
    }
    if (!best) return null;
    const rest = best.spec.stripPrefix !== false
      ? pathname.slice(best.prefix.length) || "/"
      : pathname;
    const targetPath = rest.startsWith("/") ? rest : `/${rest}`;
    return {
      spec: best.spec,
      routePrefix: best.prefix,
      targetPath,
      endpoints: snap.endpoints.get(best.spec.name) ?? [],
    };
  }

  /** 全集群跨物理机不断流负载均衡反代：跨所有节点健康端点轮询，遇整机断电/502/503 立即切备。 */
  async proxyClusterHttp(req: Request, pathname: string, search = ""): Promise<Response | null> {
    const matched = await this.matchClusterRoute(pathname);
    if (!matched) return null;
    const { spec, targetPath, endpoints } = matched;

    const ready = endpoints.filter((e) => e.state === "ready");
    const candidates = ready.length > 0 ? ready : endpoints;
    if (candidates.length === 0) {
      // 回退尝试本机 runtime（覆盖尚未写入租约的极短窗口）
      const fallback = await this.opts.runtime.proxyHttp(req, pathname, search);
      if (fallback) return fallback;
      return Response.json({ error: `服务 ${spec.name} 全集群暂无就绪副本` }, { status: 503 });
    }

    const stat = this.proxyStats.get(spec.name) ?? { requests: 0, errors: 0, failovers: 0, lastLatencyMs: null, totalLatencyMs: 0 };
    this.proxyStats.set(spec.name, stat);

    const cur = this.rrCursor.get(spec.name) ?? 0;
    const startIdx = cur % candidates.length;
    this.rrCursor.set(spec.name, (cur + 1) % 1_000_000);
    const ordered = [...candidates.slice(startIdx), ...candidates.slice(0, startIdx)];

    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const bodyBuf = hasBody ? await req.arrayBuffer() : undefined;
    const forwardHeaders = new Headers(req.headers);
    forwardHeaders.delete("host");
    forwardHeaders.delete("connection");

    const t0 = Date.now();
    let lastErr = "upstream unavailable";

    for (let i = 0; i < ordered.length; i += 1) {
      const ep = ordered[i]!;
      try {
        const upstream = await fetch(`${ep.url}${targetPath}${search}`, {
          method: req.method,
          headers: forwardHeaders,
          body: bodyBuf,
          redirect: "manual",
          signal: req.signal,
        });
        if ((upstream.status === 502 || upstream.status === 503) && i + 1 < ordered.length) {
          stat.failovers += 1;
          lastErr = `${ep.id} HTTP ${upstream.status}`;
          continue;
        }
        const latencyMs = Date.now() - t0;
        stat.requests += 1;
        stat.lastLatencyMs = latencyMs;
        stat.totalLatencyMs += latencyMs;
        const headers = new Headers(upstream.headers);
        headers.set("x-mos-service", spec.name);
        headers.set("x-mos-node", ep.nodeId);
        headers.set("x-mos-replica", ep.id);
        headers.set("x-mos-latency-ms", String(latencyMs));
        return new Response(upstream.body, { status: upstream.status, headers });
      } catch (err) {
        if (i + 1 < ordered.length) stat.failovers += 1;
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    stat.errors += 1;
    return Response.json({ error: `服务 ${spec.name} 全集群副本均不可达：${lastErr}` }, { status: 502 });
  }

  /** 返回全集群聚合视角的服务列表（包含每台物理机分派数、跨机实时端点与本机日志）。 */
  async listClusterViews(): Promise<ClusterServiceView[]> {
    const specs = await listRuntimeSpecs(this.opts.kv);
    const out: ClusterServiceView[] = [];
    for (const spec of specs) {
      const routePrefix = normalizeRoutePrefix(spec.name, spec.routePrefix);
      const localView = this.opts.runtime.viewOf(spec.name);
      const rawAssign = await this.opts.kv.get(assignKey(spec.name));
      let assignment: ClusterAssignment = {
        service: spec.name,
        totalDesired: spec.enabled ? spec.replicas : 0,
        byNode: localView ? { [this.opts.selfNodeId]: localView.totalReplicas } : {},
        nodeZones: localView ? { [this.opts.selfNodeId]: this.opts.zone || "default" } : {},
        updatedAt: spec.updatedAt,
      };
      if (rawAssign) {
        try {
          assignment = JSON.parse(rawAssign) as ClusterAssignment;
        } catch {
          // keep fallback
        }
      }
      const endpoints = spec.upstreams?.length && !spec.command?.length
        ? (localView?.replicas ?? []).map((r) => ({
            id: r.id,
            nodeId: "external",
            url: r.endpoint,
            port: r.port,
            state: r.state,
          }))
        : await this.resolveClusterEndpoints(spec.name);

      const ready = endpoints.filter((e) => e.state === "ready").length;
      const total = endpoints.length;
      const desired = spec.enabled ? spec.replicas : 0;
      const phase: ClusterServiceView["phase"] = !spec.enabled || desired === 0
        ? "stopped"
        : ready >= desired
          ? "ready"
          : ready > 0
            ? "degraded"
            : total > 0
              ? "starting"
              : localView?.phase === "error"
                ? "error"
                : "starting";

      const pStat = this.proxyStats.get(spec.name);
      const reqs = (pStat?.requests ?? 0) + (localView?.stats.requests ?? 0);
      const errs = (pStat?.errors ?? 0) + (localView?.stats.errors ?? 0);
      const failovers = (pStat?.failovers ?? 0) + (localView?.stats.failovers ?? 0);
      const avgLatencyMs = pStat && pStat.requests > 0
        ? Math.round(pStat.totalLatencyMs / pStat.requests)
        : (localView?.stats.avgLatencyMs ?? null);

      out.push({
        spec,
        routePrefix,
        desiredReplicas: desired,
        clusterReadyReplicas: ready,
        clusterTotalReplicas: total,
        phase,
        assignment,
        endpoints,
        localView,
        stats: {
          requests: reqs,
          errors: errs,
          failovers,
          lastLatencyMs: pStat?.lastLatencyMs ?? localView?.stats.lastLatencyMs ?? null,
          avgLatencyMs,
        },
      });
    }
    return out;
  }

  /** 优雅退出时注销本机所有端点租约并停止同步定时器。 */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    const localViews = this.opts.runtime.listViews();
    await Promise.all(
      localViews.map((v) => this.opts.kv.del(endpointKey(v.spec.name, this.opts.selfNodeId)).catch(() => {})),
    );
  }
}
