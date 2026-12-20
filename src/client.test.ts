import { afterEach, describe, expect, test } from "bun:test";
import {
  deleteRecord,
  getFile,
  getFileBytes,
  getRecord,
  getRecordVersioned,
  getTask,
  listWorkers,
  putFile,
  putRecord,
  putRecordIf,
  submitTask,
  type SystemEnv,
} from "./client.ts";

type Call = { url: string; init?: RequestInit };

const realFetch = globalThis.fetch;
let calls: Call[] = [];

afterEach(() => {
  globalThis.fetch = realFetch;
  calls = [];
});

function mockFetch(respond: (call: Call) => Response): void {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = {
      url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      init,
    };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
}

function header(call: Call, name: string): string | null {
  return new Headers(call.init?.headers).get(name);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const env: SystemEnv = {
  RECORD_URL: "http://record.test:9820/",
  S3DFS_API_URL: "http://files.test:9000/",
  STARDUST_API_URL: "http://jobs.test:9740/",
  STARDUST_TOKEN: "test-token",
};

describe("记录请求", () => {
  test("写记录时带命名空间、编码键并原样发送字节", async () => {
    mockFetch(() => new Response(null, { status: 204 }));
    const body = new Uint8Array([0, 1, 127, 255]);
    await putRecord(env, "team-a", "task/任务?#", body);

    expect(calls[0].url).toBe("http://record.test:9820/_dleveldb/kv/put");
    expect(calls[0].init?.method).toBe("POST");
    expect(header(calls[0], "x-dleveldb-namespace")).toBe("team-a");
    expect(header(calls[0], "x-dleveldb-key")).toBe(encodeURIComponent("task/任务?#"));
    expect(calls[0].init?.body).toBe(body);
  });

  test("记录不存在返回 null，删除返回服务确认", async () => {
    mockFetch((call) => {
      if (call.url.includes("/kv/get")) return new Response("missing", { status: 404 });
      return json({ deleted: true });
    });

    expect(await getRecord(env, "team-a", "a/b")).toBeNull();
    expect(await deleteRecord(env, "team-a", "a/b")).toBe(true);
    expect(calls.map((call) => call.url)).toEqual([
      "http://record.test:9820/_dleveldb/kv/get?key=a%2Fb",
      "http://record.test:9820/_dleveldb/kv/delete",
    ]);
    expect(calls.map((call) => header(call, "x-dleveldb-namespace"))).toEqual(["team-a", "team-a"]);
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({ key: "a/b" });
  });

  test("条件写入带上版本或不存在条件，412 返回 false，读取带回版本号", async () => {
    mockFetch((call) => {
      if (call.url.includes("/kv/get")) return new Response("v", { headers: { "x-dleveldb-version": "17.42" } });
      return new Response("{}", { status: header(call, "x-dleveldb-if-match") === "stale" ? 412 : 200 });
    });
    expect(await getRecordVersioned(env, "sys", "member-head")).toEqual({ body: "v", version: "17.42" });
    expect(await putRecordIf(env, "sys", "member-head", "x", null)).toBe(true);
    expect(header(calls[1], "x-dleveldb-if-none-match")).toBe("*");
    expect(calls[1].url).toBe("http://record.test:9820/_dleveldb/kv/put-if");
    expect(await putRecordIf(env, "sys", "member-head", "x", "stale")).toBe(false);
  });

  test("条件写入遇到主副本不可达时抛错，不当成冲突", async () => {
    mockFetch(() => new Response("primary unreachable", { status: 503 }));
    await expect(putRecordIf(env, "sys", "k", "x", "1.2")).rejects.toThrow("503");
  });

  test("记录服务不带版本号时说明要升级 dleveldb", async () => {
    mockFetch(() => new Response("v"));
    await expect(getRecordVersioned(env, "sys", "k")).rejects.toThrow("put-if");
  });

  test("写记录失败时把命名空间写进错误", async () => {
    mockFetch(() => new Response("busy", { status: 503 }));
    await expect(putRecord(env, "team-a", "task/1", "body")).rejects.toThrow("team-a");
  });
});

describe("文件请求", () => {
  test("读写对象都带命名空间，并对对象键逐段编码", async () => {
    mockFetch(() => new Response("", { status: 200 }));
    await putFile(env, "team-a", "files", "目录/空格?#.txt", "cargo");
    expect(calls[0].url).toBe(
      "http://files.test:9000/files/%E7%9B%AE%E5%BD%95/%E7%A9%BA%E6%A0%BC%3F%23.txt",
    );
    expect(calls[0].init?.method).toBe("PUT");
    expect(calls[0].init?.body).toBe("cargo");
    expect(header(calls[0], "x-s3dfs-namespace")).toBe("team-a");
  });

  test("对象不存在返回 null，读到对象时保留内容类型与字节", async () => {
    mockFetch((call) => {
      if (call.init?.method === "PUT") return new Response(null, { status: 204 });
      if (call.url.includes("missing")) return new Response("absent", { status: 404 });
      return new Response(new Uint8Array([0, 128, 255]), {
        headers: { "content-type": "application/octet-stream" },
      });
    });

    expect(await getFile(env, "team-a", "files", "missing")).toBeNull();
    const found = await getFileBytes(env, "team-a", "files", "present");
    expect(found?.contentType).toBe("application/octet-stream");
    expect(Array.from(found?.bytes ?? [])).toEqual([0, 128, 255]);
  });

  test("配置对象存储密钥后仍保留命名空间，并给请求加签名", async () => {
    mockFetch(() => new Response("", { status: 200 }));
    await getFile({ ...env, S3DFS_ACCESS_KEY: "key", S3DFS_SECRET_KEY: "secret" }, "team-a", "files", "a.txt");
    expect(header(calls[0], "x-s3dfs-namespace")).toBe("team-a");
    expect(header(calls[0], "authorization")).toMatch(/^AWS4-HMAC-SHA256 Credential=key\//);
    expect(header(calls[0], "x-amz-content-sha256")).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("任务请求", () => {
  test("提交任务时带令牌、命名空间、命令和幂等键", async () => {
    mockFetch(() => json({ created: true, job: { id: "job-1", status: "queued" } }));
    const result = await submitTask(env, "team-a", {
      idempotencyKey: "same-work",
      command: ["echo", "ok"],
      env: { MODE: "test" },
      label: "mos.task.native.any.any",
    });

    expect(result.job?.id).toBe("job-1");
    expect(header(calls[0], "authorization")).toBe("Bearer test-token");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      idempotencyKey: "same-work",
      command: ["echo", "ok"],
      env: { MODE: "test" },
      label: "mos.task.native.any.any",
      namespace: "team-a",
    });
  });

  test("任务编号编码后放入路径，取日志和结果也带令牌", async () => {
    mockFetch(() => json({ job: { id: "job/1", status: "running" } }));
    await getTask(env, "job/1 ?#");
    expect(calls[0].url).toBe("http://jobs.test:9740/v1/jobs/job%2F1%20%3F%23");
    expect(header(calls[0], "authorization")).toBe("Bearer test-token");
  });

  test("工人列表缺失时返回空数组，避免把坏响应当成有工人", async () => {
    mockFetch(() => json({}));
    expect(await listWorkers(env)).toEqual([]);
  });
});
