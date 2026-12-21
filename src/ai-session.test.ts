import { describe, expect, test } from "bun:test";
import type { SystemEnv } from "./client.ts";
import { recordAiDecision, resumeAiSession } from "./ai-session.ts";

describe("AI 对话决策落账与跨节点续接", () => {
  test("把提交与确认写入 KVDB mos，另一侧仅凭命名空间即可续接上下文", async () => {
    const store = new Map<string, string>();
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        const ns = url.searchParams.get("namespace") ?? req.headers.get("x-dleveldb-namespace") ?? "";
        const rawKey = url.searchParams.get("key") ?? req.headers.get("x-dleveldb-key") ?? "";
        const key = `${ns}/${decodeURIComponent(rawKey)}`;
        if (url.pathname.endsWith("/kv/put") && req.method === "POST") {
          store.set(key, await req.text());
          return new Response("ok");
        }
        if (url.pathname.endsWith("/kv/get") && req.method === "GET") {
          const val = store.get(key);
          return val !== undefined ? new Response(val) : new Response("not found", { status: 404 });
        }
        return new Response("not found", { status: 404 });
      },
    });
    const env: SystemEnv = { RECORD_URL: `http://127.0.0.1:${server.port}` };
    try {
      await recordAiDecision(env, "mos", "sess-1", {
        at: 1000,
        node: "node1",
        actor: "neo",
        kind: "submit",
        summary: "提交数据处理任务",
        jobId: "job_123",
        files: ["files/report.txt"],
      });
      await recordAiDecision(env, "mos", "sess-1", {
        at: 2000,
        node: "node1",
        actor: "bruce",
        kind: "confirm",
        summary: "确认结果并归档",
        jobId: "job_123",
      });

      const resumed = await resumeAiSession(env, "mos");
      expect(resumed).not.toBeNull();
      expect(resumed?.sessionId).toBe("sess-1");
      expect(resumed?.decisions).toHaveLength(2);
      expect(resumed?.decisions[1].kind).toBe("confirm");
      expect(resumed?.decisions[0].files).toEqual(["files/report.txt"]);
    } finally {
      server.stop(true);
    }
  });
});
