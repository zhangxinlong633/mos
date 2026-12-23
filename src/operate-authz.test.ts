import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { outputWriteAllowed, type GrantRecord } from "./grant.ts";
import { buildTaskRecord, jobOutputKeys } from "./task-record.ts";

const program = {
  name: "echo",
  os: "any",
  arch: "any",
  command: ["echo", "ok"],
};

async function cluster() {
  const dir = await mkdtemp(path.join(tmpdir(), "mos-authz-"));
  const programFile = path.join(dir, "echo.json");
  await Bun.write(programFile, JSON.stringify(program));
  const records = new Map<string, string>();
  const jobs = new Map<string, { id: string; namespace: string; status: string }>();
  const audits: { action?: string; ok?: boolean; error?: string }[] = [];
  const grants = new Map<string, GrantRecord>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const ns = req.headers.get("x-dleveldb-namespace") ?? "";
      if (url.pathname === "/v1/workers") {
        return Response.json({
          workers: [{
            id: "w0",
            stale: false,
            drain: false,
            labels: [
              "mos.node.os.darwin",
              "mos.node.arch.arm64",
              "mos.task.native.any.any",
              "mos.cap.native.darwin.arm64.8.8192.0",
            ],
          }],
        });
      }
      if (url.pathname === "/v1/jobs" && req.method === "POST") {
        const input = await req.json() as { namespace?: string };
        const id = `job_${jobs.size + 1}`;
        jobs.set(id, { id, namespace: input.namespace ?? "", status: "queued" });
        return Response.json({ created: true, job: { id, status: "queued", namespace: input.namespace } });
      }
      if (url.pathname === "/v1/jobs" && req.method === "GET") {
        const want = url.searchParams.get("namespace") ?? "";
        return Response.json({ jobs: [...jobs.values()].filter((job) => job.namespace === want) });
      }
      if (url.pathname.startsWith("/v1/jobs/") && req.method === "GET") {
        const id = url.pathname.slice("/v1/jobs/".length);
        const job = jobs.get(id);
        return job ? Response.json({ job }) : new Response("missing", { status: 404 });
      }
      if (url.pathname.startsWith("/v1/jobs/") && url.pathname.endsWith("/cancel") && req.method === "POST") {
        const id = url.pathname.slice("/v1/jobs/".length, -"/cancel".length);
        const job = jobs.get(id);
        if (job) job.status = "cancelled";
        return Response.json({ job });
      }
      if (url.pathname === "/_s3dfs/health") return Response.json({ ok: true, indexOk: true });
      if (url.pathname === "/_dleveldb/kv/get") {
        const key = url.searchParams.get("key") ?? "";
        const value = records.get(`${ns}/${key}`);
        return value === undefined ? new Response(null, { status: 404 }) : new Response(value);
      }
      if (url.pathname === "/_dleveldb/kv/put") {
        const key = decodeURIComponent(req.headers.get("x-dleveldb-key") ?? "");
        const body = await req.text();
        records.set(`${ns}/${key}`, body);
        if (key.startsWith("audit/")) audits.push(JSON.parse(body) as { action?: string; ok?: boolean; error?: string });
        if (key.startsWith("grant/")) grants.set(key.slice("grant/".length), JSON.parse(body) as GrantRecord);
        return new Response("ok");
      }
      if (url.pathname === "/_dleveldb/kv/scan") {
        const body = await req.json() as { prefix?: string };
        const prefix = `${ns}/${body.prefix ?? ""}`;
        const objects = [...records.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key: key.slice(ns.length + 1) }));
        return Response.json({ objects });
      }
      return new Response(null, { status: 404 });
    },
  });
  const origin = server.url.origin;
  function envFor(caller: string, namespace: string): Record<string, string> {
    return {
      ...process.env,
      STARDUST_API_URL: origin,
      RECORD_URL: origin,
      S3DFS_API_URL: origin,
      MOS_NODES: "static=darwin/arm64",
      MOS_NAMESPACE: namespace,
      MOS_SYSTEM_NAMESPACE: "mos-system",
      MOS_AUTHZ: "1",
      MOS_CALLER: caller,
      MOS_ACTOR: caller,
    };
  }
  async function operate(caller: string, namespace: string, request: object) {
    const proc = Bun.spawn([process.execPath, path.join(import.meta.dir, "operate.ts")], {
      env: envFor(caller, namespace),
      stdin: new Blob([JSON.stringify(request)]),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited]);
    return { out, err, code };
  }
  function grant(subject: string, roles: Record<string, GrantRecord["roles"][string]>) {
    const record = { subject, roles };
    records.set(`mos-system/grant/${subject}`, JSON.stringify(record));
    grants.set(subject, record);
  }
  function putTask(namespace: string, id: string, caller: string) {
    const record = buildTaskRecord({
      id,
      program: "echo",
      namespace,
      caller,
      outputs: jobOutputKeys(namespace, id),
    });
    records.set(`${namespace}/task/${id}`, JSON.stringify(record));
    jobs.set(id, { id, namespace, status: "queued" });
    return record;
  }
  return {
    programFile,
    records,
    jobs,
    audits,
    grant,
    putTask,
    operate,
    origin,
    async [Symbol.asyncDispose]() {
      server.stop(true);
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe("按命名空间授权", () => {
  test("只读主体提交被拒，并写下审计", async () => {
    await using c = await cluster();
    c.grant("reader", { mos: "read" });
    const got = await c.operate("reader", "mos", { op: "submit", program: c.programFile });
    expect(got.code).not.toBe(0);
    expect(got.err).toMatch(/只读|提交者/);
    expect(c.jobs.size).toBe(0);
    expect(c.audits.some((row) => row.action === "authz.submit" && row.ok === false)).toBe(true);
  });

  test("命名空间 A 的提交者看不到 B 的任务", async () => {
    await using c = await cluster();
    c.grant("alice", { "team-a": "submit" });
    c.putTask("team-b", "job_b", "bob");
    const listed = await c.operate("alice", "team-b", { op: "list", format: "json" });
    expect(listed.code).not.toBe(0);
    expect(listed.err).toMatch(/team-b/);
    const got = await c.operate("alice", "team-a", { op: "get", id: "job_b" });
    expect(got.code).not.toBe(0);
  });

  test("提交者只能取消自己的任务", async () => {
    await using c = await cluster();
    c.grant("alice", { mos: "submit" });
    c.putTask("mos", "job_bob", "bob");
    const denied = await c.operate("alice", "mos", { op: "delete", id: "job_bob" });
    expect(denied.code).not.toBe(0);
    expect(denied.err).toMatch(/自己/);
    expect(c.jobs.get("job_bob")?.status).toBe("queued");
  });

  test("声明以外的输出键不能写", () => {
    const files = [{ bucket: "files", key: "out.txt" }];
    expect(outputWriteAllowed(files, "files", "out.txt")).toBe(true);
    expect(outputWriteAllowed(files, "files", "secret.txt")).toBe(false);
    expect(outputWriteAllowed(files, "stardust", "out.txt")).toBe(false);
  });

  test("预签名只能写声明的那个键，换键或去掉签名都失败", async () => {
    const { remoteFileEnv } = await import("./work-files.ts");
    const env = remoteFileEnv({
      apiBase: "http://s3.test",
      namespace: "mos",
      inputs: [],
      files: [{ bucket: "files", key: "out.txt" }],
      credentials: { accessKey: "k", secretKey: "s", region: "us-east-1" },
      now: new Date("2026-12-20T00:00:00Z"),
    });
    const declared = new URL(env.MOS_OUTPUT_0!);
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (!url.searchParams.get("X-Amz-Signature")) return new Response("missing", { status: 403 });
        if (url.pathname !== declared.pathname) return new Response("undeclared", { status: 403 });
        if (url.searchParams.get("X-Amz-Signature") !== declared.searchParams.get("X-Amz-Signature")) {
          return new Response("bad sig", { status: 403 });
        }
        return new Response("ok");
      },
    });
    try {
      const origin = server.url.origin;
      const ok = await fetch(`${origin}${declared.pathname}${declared.search}`, {
        method: "PUT",
        headers: { "x-s3dfs-namespace": "mos" },
        body: "cargo",
      });
      expect(ok.status).toBe(200);
      const other = await fetch(`${origin}/files/secret.txt${declared.search}`, {
        method: "PUT",
        headers: { "x-s3dfs-namespace": "mos" },
        body: "nope",
      });
      expect(other.status).toBe(403);
      const bare = await fetch(`${origin}/files/out.txt`, { method: "PUT", body: "nope" });
      expect(bare.status).toBe(403);
    } finally {
      server.stop(true);
    }
  });

  test("开了授权又要写业务文件时，没有 S3 密钥就拒绝", async () => {
    await using c = await cluster();
    c.grant("alice", { mos: "submit" });
    const got = await c.operate("alice", "mos", {
      op: "submit",
      program: c.programFile,
      files: [{ bucket: "files", key: "out.txt" }],
    });
    expect(got.code).not.toBe(0);
    expect(got.err).toMatch(/S3 密钥/);
    expect(c.jobs.size).toBe(0);
  });
});

describe("网关按调用方授权", () => {
  test("只读调用方经网关提交得到 403", async () => {
    await using c = await cluster();
    c.grant("console", { mos: "ops" });
    c.grant("reader", { mos: "read" });
    const root = path.join(import.meta.dir, "..");
    const proc = Bun.spawn([process.execPath, "scripts/client-serve.ts"], {
      cwd: root,
      env: {
        ...process.env,
        MOS_ROOT: root,
        STARDUST_API_URL: c.origin,
        RECORD_URL: c.origin,
        S3DFS_API_URL: c.origin,
        MOS_NAMESPACE: "mos",
        MOS_SYSTEM_NAMESPACE: "mos-system",
        MOS_AUTHZ: "1",
        MOS_CALLER: "console",
        CLIENT_PORT: "0",
        MOS_GATEWAY_TOKEN: "",
      },
      stdout: "pipe",
      stderr: "pipe",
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
      const denied = await fetch(`http://127.0.0.1:${port}/api/submit`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-mos-caller": "reader" },
        body: JSON.stringify({ program: c.programFile }),
      });
      expect(denied.status).toBe(403);
      const body = await denied.json() as { error?: string };
      expect(body.error ?? "").toMatch(/reader/);
      expect(c.jobs.size).toBe(0);

      // 代理不能变成控制面跳板：任务 API 端口被拒；只读以下的调用方连代理也要授权。
      const proxied = await fetch(`http://127.0.0.1:${port}/proxy/http/9740/v1/jobs`, {
        headers: { "x-mos-caller": "reader" },
      });
      expect(proxied.status).toBe(403);
      const stranger = await fetch(`http://127.0.0.1:${port}/proxy/http/5901/`, {
        headers: { "x-mos-caller": "stranger" },
      });
      expect(stranger.status).toBe(403);
      // 加固后不再对任意来源发 CORS
      expect(proxied.headers.get("access-control-allow-origin")).toBeNull();
      // 审计接口按请求主体核对：只读读不到
      const audit = await fetch(`http://127.0.0.1:${port}/api/audit`, { headers: { "x-mos-caller": "reader" } });
      expect(audit.status).toBe(403);
    } finally {
      proc.kill();
      await proc.exited;
    }
  });
});

describe("授权未开启", () => {
  test("没开 MOS_AUTHZ 时提交不查授权记录", async () => {
    await using c = await cluster();
    const proc = Bun.spawn([process.execPath, path.join(import.meta.dir, "operate.ts")], {
      env: {
        ...process.env,
        STARDUST_API_URL: c.origin,
        RECORD_URL: c.origin,
        S3DFS_API_URL: c.origin,
        MOS_NODES: "static=darwin/arm64",
        MOS_NAMESPACE: "mos",
        MOS_AUTHZ: "0",
      },
      stdin: new Blob([JSON.stringify({ op: "submit", program: c.programFile })]),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited]);
    if (code !== 0) throw new Error(err || out);
    expect(code).toBe(0);
    expect(err).toBe("");
    expect(out).toMatch(/job_/);
  });
});
