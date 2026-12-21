import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { workerLabels, type WorkerHeartbeat } from "./task-placement.ts";
import { businessIdempotencyKey } from "./idempotency.ts";
import { buildTaskRecord, jobOutputKeys, type TaskRecord } from "./task-record.ts";

const manifest = {
  name: "compute", command: ["echo", "ok"], timeoutSec: 900,
  resources: { gpu: 2, cpu: 8, memoryMiB: 32768 },
};

async function cluster(size = 20) {
  const dir = await mkdtemp(path.join(tmpdir(), "mos-placement-"));
  const program = path.join(dir, "program.json");
  await Bun.write(program, JSON.stringify(manifest));
  const workers: WorkerHeartbeat[] = Array.from({ length: size }, (_, i) => ({
    id: `w${i}`, stale: i === size - 2, drain: i === size - 1,
    labels: workerLabels({
      id: `w${i}`, os: "linux", arch: "amd64", wasm: false,
      capacity: i === 0 ? undefined : { cpu: 16, memoryMiB: 65536, gpu: i < size / 2 ? 0 : 2 },
    }),
  }));
  const records = new Map<string, TaskRecord>();
  const submissions: { label: string; timeoutSec: number; idempotencyKey: string }[] = [];
  const existing = new Map<string, { label: string; timeoutSec: number; id?: string }>();
  const job = {
    id: "j",
    status: "queued",
    exitCode: null as number | null,
    createdAt: null as string | null,
    claimedAt: null as string | null,
    executionStartedAt: null as string | null,
    executionFinishedAt: null as string | null,
    finishedAt: null as string | null,
    updatedAt: null as string | null,
  };
  const jobResult = "任务结果正文".repeat(200);
  const failedSubmissions = new Set<string>();
  const failedRecords = new Set<string>();
  const hold = { submit: undefined as { entered: () => void; pause: Promise<void> } | undefined };
  const metrics = { workers: 0, concurrent: 0, peak: 0, identityWrites: 0, storageChecks: 0, jobReads: 0 };
  let resultReads = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/workers") {
        metrics.workers++;
        return Response.json({ workers });
      }
      if (url.pathname === "/v1/jobs" && req.method === "POST") {
        const input = await req.json() as typeof submissions[number];
        submissions.push(input);
        metrics.peak = Math.max(metrics.peak, ++metrics.concurrent);
        if (hold.submit) {
          hold.submit.entered();
          await hold.submit.pause;
        }
        if (size > 20) await Bun.sleep(4);
        metrics.concurrent--;
        if (failedSubmissions.has(input.idempotencyKey)) return new Response("worker queue unavailable", { status: 503 });
        const previous = existing.get(input.idempotencyKey);
        const spec = previous ?? {
          label: input.label, timeoutSec: input.timeoutSec, id: size > 20 ? `j-${input.idempotencyKey}` : job.id,
        };
        existing.set(input.idempotencyKey, spec);
        return Response.json({ created: !previous, job: { id: job.id, status: "queued", ...spec } });
      }
      if (url.pathname === "/v1/jobs/j/log") return Response.json({ text: "任务日志：最后一行" });
      if (url.pathname === "/v1/jobs/j/result") return Response.json({ text: jobResult });
      if (url.pathname.startsWith("/v1/jobs/")) {
        metrics.jobReads++;
        return Response.json({ job });
      }
      if (url.pathname === "/_s3dfs/health") {
        metrics.storageChecks++;
        return Response.json({ ok: true, indexOk: true });
      }
      if (url.pathname === "/_dleveldb/kv/get") {
        const value = records.get(url.searchParams.get("key")!);
        return value ? Response.json(value) : new Response(null, { status: 404 });
      }
      if (url.pathname === "/_dleveldb/kv/put") {
        const key = decodeURIComponent(req.headers.get("x-dleveldb-key")!);
        if (key.startsWith("node/")) metrics.identityWrites++;
        if (failedRecords.has(key)) return new Response(null, { status: 503 });
        records.set(key, await req.json() as TaskRecord);
        return new Response("ok");
      }
      if (url.pathname.endsWith("/result")) {
        resultReads++;
        return new Response("ok");
      }
      return new Response(null, { status: 404 });
    },
  });
  const origin = server.url.origin;
  const mockEnv = {
    ...process.env, STARDUST_API_URL: origin, RECORD_URL: origin, S3DFS_API_URL: origin,
    MOS_NODES: "static=linux/amd64", MOS_NAMESPACE: "test",
  };
  async function operate(request: object) {
    const proc = Bun.spawn([process.execPath, path.join(import.meta.dir, "operate.ts")], {
      env: mockEnv,
      stdin: new Blob([JSON.stringify({ program, ...request })]), stdout: "pipe", stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited]);
    if (code !== 0) throw new Error(err.trim());
    return JSON.parse(out);
  }
  return {
    workers, records, submissions, operate, job, existing, program, metrics, mockEnv, failedSubmissions, failedRecords,
    hold,
    resultReads: () => resultReads,
    async [Symbol.asyncDispose]() {
      server.stop(true);
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test("200 工人、200 任务：批量提交复用心跳、探活与身份写入，限制并发并保持回执顺序", async () => {
  await using c = await cluster(200);
  const jobs = Array.from({ length: 200 }, (_, i) => ({
    program: c.program, idempotencyKey: `batch-${i}`, files: [{ bucket: "files", key: `out-${i}` }],
  }));
  const batch = await c.operate({ op: "submit-batch", jobs });
  expect(batch.accepted).toBe(200);
  expect(batch.failed).toBe(0);
  expect(batch.results.map((entry: { idempotencyKey: string }) => entry.idempotencyKey))
    .toEqual(jobs.map((entry) => entry.idempotencyKey));
  expect(c.metrics.workers).toBe(1);
  expect(c.metrics.storageChecks).toBe(1);
  expect(c.metrics.identityWrites).toBe(1);
  expect(c.metrics.peak).toBeGreaterThan(1);
  expect(c.metrics.peak).toBeLessThanOrEqual(8);
  expect(c.metrics.jobReads).toBe(0);
  expect(c.submissions.every(({ label }) => c.workers[100].labels?.includes(label))).toBe(true);
  expect(c.submissions.every(({ label }) => !c.workers[1].labels?.includes(label))).toBe(true);
});

test("批量部分失败保留已排队编号，重试修复任务记录且不重复创建", async () => {
  await using c = await cluster(200);
  const jobs = ["ok", "queue-error", "record-error"].map((idempotencyKey) => ({ program: c.program, idempotencyKey }));
  c.failedSubmissions.add("queue-error");
  c.failedRecords.add("task/j-record-error");
  const first = await c.operate({ op: "submit-batch", jobs });
  expect(first.accepted).toBe(1);
  expect(first.failed).toBe(2);
  expect(first.results[1]).toMatchObject({ ok: false, idempotencyKey: "queue-error" });
  expect(first.results[2]).toMatchObject({ ok: false, jobId: "j-record-error" });
  c.failedSubmissions.clear();
  c.failedRecords.clear();
  const retry = await c.operate({ op: "submit-batch", jobs: jobs.slice(1) });
  expect(retry.accepted).toBe(2);
  expect(retry.results[1]).toMatchObject({ ok: true, jobId: "j-record-error", created: false });
  expect(c.records.get("task/j-record-error")?.state).toBe("scheduled");
  expect(c.existing.size).toBe(3);
  expect(c.metrics.workers).toBe(2);
});

test("批量缺少或重复显式键时整批拒绝，不落队列或者任务账", async () => {
  await using c = await cluster();
  const item = { program: c.program, idempotencyKey: "one" };
  for (const jobs of [[item, item], [item, { program: c.program }]]) {
    await expect(c.operate({ op: "submit-batch", jobs })).rejects.toThrow(/idempotencyKey/);
  }
  expect(c.submissions).toHaveLength(0);
  expect(c.records.size).toBe(0);
  expect(c.metrics.workers).toBe(0);
});

test("网关批量入口校验令牌与请求，不同调用方同时提交都完成，同一调用方超额才限流", async () => {
  await using c = await cluster();
  const token = "test-gateway-token";
  const root = path.join(import.meta.dir, "..");
  const proc = Bun.spawn([process.execPath, "scripts/client-serve.ts"], {
    cwd: root, env: { ...c.mockEnv, MOS_ROOT: root, MOS_GATEWAY_TOKEN: token, CLIENT_PORT: "0", MOS_GATEWAY_BURST: "1", MOS_GATEWAY_RATE: "0.001" },
    stdout: "pipe", stderr: "inherit",
  });
  try {
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let stdout = "";
    let port: string | undefined;
    while (!port) {
      const { done, value } = await reader.read();
      if (done) throw new Error("网关启动失败");
      stdout += decoder.decode(value, { stream: true });
      port = /Mos API 网关 http:\/\/127\.0\.0\.1:(\d+)\//.exec(stdout)?.[1];
    }
    reader.releaseLock();
    const url = `http://127.0.0.1:${port}/api/submit-batch`;
    const submit = (body: object, auth?: string, caller = "a") => fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json", "x-mos-caller": caller,
        ...(auth ? { authorization: `Bearer ${auth}` } : {}),
      },
      body: JSON.stringify(body),
    });
    const jobs = [{ program: c.program, idempotencyKey: "gw-200" }];
    expect((await submit({ jobs })).status).toBe(401);
    expect((await submit({ jobs: [] }, token)).status).toBe(400);
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    c.hold.submit = { entered: entered.resolve, pause: resume.promise };
    const first = submit({ jobs }, token, "a");
    const second = submit({ jobs: [{ program: c.program, idempotencyKey: "gw-201" }] }, token, "b");
    try {
      await Promise.race([entered.promise, first.then(() => { throw new Error("批量没有进入提交"); })]);
      const busy = await submit({ jobs: [{ program: c.program, idempotencyKey: "gw-202" }] }, token, "a");
      expect(busy.status).toBe(429);
      expect(busy.headers.has("retry-after")).toBe(true);
    } finally {
      c.hold.submit = undefined;
      resume.resolve();
    }
    const [a, b] = await Promise.all([first, second]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(await a.json()).toMatchObject({
      accepted: 1, failed: 0, results: [{ ok: true, jobId: "j", idempotencyKey: "gw-200" }],
    });
    expect(await b.json()).toMatchObject({ accepted: 1, failed: 0, results: [{ ok: true, idempotencyKey: "gw-201" }] });
    expect(c.metrics.workers).toBe(1);
    expect((await submit({ jobs }, token, "c")).status).toBe(200);
    expect(c.metrics.workers).toBe(1);
  } finally {
    proc.kill();
    await proc.exited;
  }
});

test("20 个工人中只有 8 个符合要求：预检只读，提交使用同一规格和执行时限", async () => {
  await using c = await cluster();
  const plan = await c.operate({ op: "plan", count: 20 });
  expect(plan.matched).toBe(8);
  expect(plan.shortfall).toBe(12);
  expect(c.records.size).toBe(0);
  expect(c.submissions).toHaveLength(0);
  await c.operate({ op: "submit" });
  expect(c.submissions[0].timeoutSec).toBe(900);
  expect(c.submissions[0].label).toBe(plan.label);
  expect(c.workers[1].labels).not.toContain(plan.label);
  expect(c.workers[10].labels).toContain(plan.label);
  expect(c.submissions[0].idempotencyKey).not.toBe(businessIdempotencyKey({ program: manifest.name }));
});

test("异构工人按工作键分散规格，预检不依赖心跳返回顺序", async () => {
  await using c = await cluster();
  c.workers.splice(0, 20, ...[2, 4].map((gpu) => ({
    id: `gpu-${gpu}`, labels: workerLabels({
      id: `gpu-${gpu}`, os: "linux", arch: "amd64", wasm: false, capacity: { cpu: 16, memoryMiB: 65536, gpu },
    }),
  })));
  const labels = new Set<string>();
  for (let i = 0; i < 8; i++) {
    const request = { op: "plan", idempotencyKey: `job-${i}` };
    const plan = await c.operate(request);
    expect(plan.matched).toBe(2);
    expect(plan.claimable).toBe(1);
    labels.add(plan.label);
    c.workers.reverse();
    expect((await c.operate(request)).label).toBe(plan.label);
  }
  expect(labels.size).toBe(2);
});

test("重试可以复用原来满足要求的规格，但不能复用低配或普通任务", async () => {
  await using c = await cluster();
  const request = { op: "submit", idempotencyKey: "retry" };
  const first = await c.operate(request);
  c.workers.splice(0, 20, { id: "replacement", labels: workerLabels({
    id: "replacement", os: "linux", arch: "amd64", wasm: false, capacity: { cpu: 16, memoryMiB: 65536, gpu: 4 },
  }) });
  const retry = await c.operate(request);
  expect(retry.created).toBe(false);
  expect(retry.job.label).toBe(first.job.label);
  for (const label of ["mos.task.native.linux.any", "mos.cap.native.linux.amd64.16.65536.1"]) {
    c.existing.set("retry", { label, timeoutSec: 900 });
    await expect(c.operate(request)).rejects.toThrow(/幂等键/);
  }
});

test("没有有效心跳不能借静态节点提交资源任务，拒绝留下审计", async () => {
  await using c = await cluster();
  c.workers.length = 0;
  await expect(c.operate({ op: "submit" })).rejects.toThrow(/gpu=2/);
  expect(c.submissions).toHaveLength(0);
  expect([...c.records.keys()].some((key) => key.startsWith("audit/"))).toBe(true);
});

test("补核时排队、运行、取消均不能读到旧结果就算成功", async () => {
  await using c = await cluster();
  c.records.set("task/j", buildTaskRecord({
    id: "j", namespace: "test", program: "work", waiting: true, outputs: jobOutputKeys("test", "j"),
  }));
  for (const [status, state] of [["queued", "scheduled"], ["running", "running"], ["cancelled", "cancelled"]]) {
    c.job.status = status;
    c.job.exitCode = 0;
    const result = await c.operate({ op: "verify", id: "j" });
    expect(result.state).toBe(state);
    expect(result.verified).toBe(false);
  }
  expect(c.resultReads()).toBe(0);
});

test("客户端停止等待时仍返回运行中的任务，之后可以补核", async () => {
  await using c = await cluster();
  c.job.status = "running";
  const result = await c.operate({ op: "submit", wait: true, waitSec: 1 });
  expect(result.waitTimedOut).toBe(true);
  expect(result.state).toBe("running");
  expect(result.job.status).toBe("running");
  expect(c.resultReads()).toBe(0);
  c.job.status = "succeeded";
  c.job.exitCode = 0;
  expect((await c.operate({ op: "verify", id: "j" })).verified).toBe(true);
}, 15000);

test("提交并核实后记录六个阶段的耗时和追踪编号", async () => {
  await using c = await cluster();
  Object.assign(c.job, {
    status: "succeeded",
    exitCode: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    claimedAt: "2026-01-01T00:00:02.000Z",
    executionStartedAt: "2026-01-01T00:00:02.500Z",
    executionFinishedAt: "2026-01-01T00:00:05.000Z",
    finishedAt: "2026-01-01T00:00:08.000Z",
    updatedAt: "2026-01-01T00:00:08.000Z",
  });
  const result = await c.operate({ op: "submit", wait: true, waitSec: 1 });
  const record = c.records.get(`task/${result.job.id}`);
  expect(record?.traceId).toMatch(/^tr_/);
  expect(record?.stages).toMatchObject({ queueMs: 2000, claimMs: 500, runMs: 2500, uploadMs: 3000 });
  expect(record?.stages?.submitMs).toBeGreaterThanOrEqual(0);
  expect(record?.stages?.verifyMs).toBeGreaterThanOrEqual(0);
});

test("失败任务也留下能定位慢阶段的耗时", async () => {
  await using c = await cluster();
  Object.assign(c.job, {
    status: "failed",
    exitCode: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    claimedAt: "2026-01-01T00:00:02.000Z",
    executionStartedAt: "2026-01-01T00:00:02.500Z",
    executionFinishedAt: "2026-01-01T00:00:05.000Z",
    finishedAt: "2026-01-01T00:00:08.000Z",
    updatedAt: "2026-01-01T00:00:08.000Z",
  });
  await expect(c.operate({ op: "submit", wait: true, waitSec: 1 })).rejects.toThrow(/没有成功/);
  const record = c.records.get("task/j");
  expect(record?.stages).toMatchObject({ queueMs: 2000, claimMs: 500, runMs: 2500, uploadMs: 3000 });
  expect(record?.stages?.verifyMs).toBeUndefined();
});

test("Neo 可以等待已有任务并读回结果与日志，不需要直接访问 stardust", async () => {
  await using c = await cluster();
  c.records.set("task/j", buildTaskRecord({
    id: "j", namespace: "test", program: "work", outputs: jobOutputKeys("test", "j"),
  }));
  Object.assign(c.job, {
    status: "succeeded",
    exitCode: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    claimedAt: "2026-01-01T00:00:02.000Z",
    executionStartedAt: "2026-01-01T00:00:02.500Z",
    executionFinishedAt: "2026-01-01T00:00:05.000Z",
    finishedAt: "2026-01-01T00:00:08.000Z",
    updatedAt: "2026-01-01T00:00:08.000Z",
  });
  const waited = await c.operate({ op: "wait", id: "j", waitSec: 1 });
  expect(waited).toMatchObject({ id: "j", state: "succeeded", verified: true });
  expect((await c.operate({ op: "result", id: "j" })).text.startsWith("任务结果正文")).toBe(true);
  expect((await c.operate({ op: "log", id: "j", maxBytes: 1024 })).text).toBe("任务日志：最后一行");
});

test("读任务正文超过上限时截断并写明原大小", async () => {
  await using c = await cluster();
  c.records.set("task/j", buildTaskRecord({
    id: "j", namespace: "test", program: "work", outputs: jobOutputKeys("test", "j"),
  }));
  const result = await c.operate({ op: "result", id: "j", maxBytes: 1 });
  expect(result.bytes).toBeGreaterThan(1024);
  expect(result.truncated).toBe(true);
  expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(1024);
});
