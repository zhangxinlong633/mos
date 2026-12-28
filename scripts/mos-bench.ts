/**
 * Mos 商用并发压测工具：
 * 1. API 压测：并发请求网关核心只读接口（/api/status /api/tasks /api/workers /api/audit /metrics），统计 RPS 与 P50/P95/P99；
 * 2. 分布式任务并发压测：通过网关 /api/submit 并发提交真实 echo 任务，轮询到终态并统计吞吐、延迟与节点分布。
 *
 * 用法：
 *   bun scripts/mos-bench.ts [--requests 60] [--concurrency 12] [--tasks 12] [--task-concurrency 6] [--user admin] [--json]
 */
import path from "node:path";
import { runConcurrent, summarizeLatencies } from "../src/bench.ts";
import { openClient } from "../src/client.ts";
import { signSession } from "../src/login.ts";
import { mosFetch, mosScheme } from "../src/tls-fetch.ts";

const root = path.resolve(import.meta.dir, "..");
const { env } = await openClient(root);

function flagNum(name: string, fallback: number): number {
  const idx = process.argv.indexOf(name);
  if (idx < 0) return fallback;
  const val = Number(process.argv[idx + 1]);
  return Number.isFinite(val) && val >= 0 ? val : fallback;
}
function flagStr(name: string, fallback: string): string {
  const idx = process.argv.indexOf(name);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1]! : fallback;
}

const apiRequests = flagNum("--requests", 60);
const apiConcurrency = flagNum("--concurrency", 12);
const taskCount = flagNum("--tasks", 12);
const taskConcurrency = flagNum("--task-concurrency", 6);
const user = flagStr("--user", "admin");
const asJson = process.argv.includes("--json");
const base = flagStr("--gateway", `${mosScheme(env)}://127.0.0.1:${env.CLIENT_PORT ?? "9780"}`).replace(/\/+$/, "");

const headers: Record<string, string> = {};
if (env.MOS_GATEWAY_TOKEN?.trim()) {
  headers.authorization = `Bearer ${env.MOS_GATEWAY_TOKEN.trim()}`;
}
if (env.MOS_LOGIN?.trim() === "1") {
  headers["x-mos-session"] = signSession(env, user);
}

const endpoints = ["/api/status", "/api/tasks", "/api/workers", "/api/audit", "/metrics"];
const apiReports: Record<string, ReturnType<typeof summarizeLatencies>> = {};

for (const ep of endpoints) {
  if (apiRequests <= 0) break;
  const { results, durationMs } = await runConcurrent(apiRequests, apiConcurrency, async () => {
    const t0 = performance.now();
    try {
      const res = await mosFetch(env, `${base}${ep}`, { headers, signal: AbortSignal.timeout(10_000) });
      await res.arrayBuffer();
      return res.ok
        ? { ok: true, ms: performance.now() - t0 }
        : { ok: false, ms: performance.now() - t0, error: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, ms: performance.now() - t0, error: err instanceof Error ? err.message : String(err) };
    }
  });
  apiReports[ep] = summarizeLatencies(results, durationMs);
}

const nodeDist: Record<string, number> = {};
let taskReport: ReturnType<typeof summarizeLatencies> | null = null;
const batchId = `bench-${Date.now().toString(36)}`;

if (taskCount > 0) {
  const { results, durationMs } = await runConcurrent(taskCount, taskConcurrency, async (idx) => {
    const t0 = performance.now();
    try {
      const res = await mosFetch(env, `${base}/api/submit`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          program: "programs/echo.json",
          idempotencyKey: `${batchId}-${idx}`,
          wait: true,
        }),
        signal: AbortSignal.timeout(60_000),
      });
      const body = await res.json().catch(() => ({})) as {
        id?: string;
        job?: { id?: string; status?: string; lease?: { workerId?: string } };
        record?: { node?: string; state?: string; verified?: boolean };
        node?: string;
        workerId?: string;
        state?: string;
        error?: string;
      };
      if (!res.ok) {
        return { ok: false, ms: performance.now() - t0, error: body.error || `HTTP ${res.status}` };
      }
      const node = body.record?.node || body.job?.lease?.workerId || body.workerId || body.node || "cluster";
      nodeDist[node] = (nodeDist[node] ?? 0) + 1;
      return { ok: true, ms: performance.now() - t0 };
    } catch (err) {
      return { ok: false, ms: performance.now() - t0, error: err instanceof Error ? err.message : String(err) };
    }
  });
  taskReport = summarizeLatencies(results, durationMs);
}

const output = {
  gateway: base,
  api: { requestsPerEndpoint: apiRequests, concurrency: apiConcurrency, reports: apiReports },
  tasks: taskReport ? { total: taskCount, concurrency: taskConcurrency, summary: taskReport, nodeDistribution: nodeDist } : null,
};

if (asJson) {
  console.log(JSON.stringify(output, null, 2));
} else {
  console.log(`=== Mos 商用压测报告 (${base}) ===`);
  if (apiRequests > 0) {
    console.log(`\n[1] 网关 API 并发压测（每接口 ${apiRequests} 次，并发 ${apiConcurrency}）`);
    for (const [ep, r] of Object.entries(apiReports)) {
      console.log(
        `  ${ep.padEnd(14)} ok=${r.ok}/${r.total}  rps=${String(r.rps).padStart(6)}  p50=${r.p50Ms}ms  p95=${r.p95Ms}ms  p99=${r.p99Ms}ms  max=${r.maxMs}ms` +
        (r.failed ? `  err=${JSON.stringify(r.errors)}` : ""),
      );
    }
  }
  if (taskReport) {
    console.log(`\n[2] 分布式任务闭环压测（${taskCount} 件 echo，并发 ${taskConcurrency}，含提交+执行+验货）`);
    console.log(
      `  echo-e2e       ok=${taskReport.ok}/${taskReport.total}  rps=${taskReport.rps}/s  p50=${taskReport.p50Ms}ms  p95=${taskReport.p95Ms}ms  max=${taskReport.maxMs}ms  total=${taskReport.durationMs}ms` +
      (taskReport.failed ? `  err=${JSON.stringify(taskReport.errors)}` : ""),
    );
    console.log(`  节点分担分布：${Object.entries(nodeDist).map(([k, v]) => `${k}=${v}`).join("  ") || "—"}`);
  }
}

const anyFail = Object.values(apiReports).some((r) => r.failed > 0) || (taskReport?.failed ?? 0) > 0;
process.exit(anyFail ? 1 : 0);
