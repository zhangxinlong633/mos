import { expect, test } from "bun:test";
import { searchTaskLogs } from "./logs.ts";

test("按关键字过滤任务日志", async () => {
  const env = { STARDUST_API_URL: "http://logs.test", STARDUST_TOKEN: "t" };
  const original = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ text: "alpha\nbeta error\n" })) as typeof fetch;
  try {
    const hits = await searchTaskLogs(env, ["job_1"], "error");
    expect(hits[0]?.hits).toEqual(["beta error"]);
  } finally {
    globalThis.fetch = original;
  }
});
