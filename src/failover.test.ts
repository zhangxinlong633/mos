import { beforeEach, describe, expect, test } from "bun:test";
import { fetchService, resetFailoverState, serviceOrigins } from "./failover.ts";

describe("多端点自动故障转移与熔断器", () => {
  beforeEach(() => resetFailoverState());

  test("解析并去重 plural URLS 与单节点主地址", () => {
    const origins = serviceOrigins({
      STARDUST_API_URLS: "https://10.0.181.190:9740/, https://10.0.181.191:9740",
      STARDUST_API_URL: "https://10.0.181.190:9740",
    }, "stardust");
    expect(origins).toEqual(["https://10.0.181.190:9740", "https://10.0.181.191:9740"]);
  });

  test("主节点连接失败或 503 时自动切到备节点，并在冷却期内优先走健康节点", async () => {
    const env = { S3DFS_API_URLS: "https://n1:9000,https://n2:9000" };
    const seen: string[] = [];
    let now = 1_000;

    const r1 = await fetchService(
      env,
      "s3dfs",
      (origin) => ({ url: `${origin}/_s3dfs/health` }),
      {
        now: () => now,
        cooldownMs: 10_000,
        fetcher: async (_env, url) => {
          const s = String(url);
          seen.push(s);
          if (s.startsWith("https://n1:9000")) throw new Error("ECONNREFUSED");
          return new Response("ok", { status: 200 });
        },
      },
    );
    expect(r1.status).toBe(200);
    expect(seen).toEqual(["https://n1:9000/_s3dfs/health", "https://n2:9000/_s3dfs/health"]);

    // 冷却期内第二次请求直接打健康节点 n2，不浪费 RTT 在 n1
    seen.length = 0;
    now = 5_000;
    const r2 = await fetchService(
      env,
      "s3dfs",
      (origin) => ({ url: `${origin}/_s3dfs/health` }),
      {
        now: () => now,
        cooldownMs: 10_000,
        fetcher: async (_env, url) => {
          seen.push(String(url));
          return new Response("ok", { status: 200 });
        },
      },
    );
    expect(r2.status).toBe(200);
    expect(seen).toEqual(["https://n2:9000/_s3dfs/health"]);

    // 冷却期过后重新探测主节点 n1
    seen.length = 0;
    now = 12_000;
    const r3 = await fetchService(
      env,
      "s3dfs",
      (origin) => ({ url: `${origin}/_s3dfs/health` }),
      {
        now: () => now,
        cooldownMs: 10_000,
        fetcher: async (_env, url) => {
          seen.push(String(url));
          return new Response("ok", { status: 200 });
        },
      },
    );
    expect(r3.status).toBe(200);
    expect(seen).toEqual(["https://n1:9000/_s3dfs/health"]);
  });

  test("502/503/504 网关错误会触发切换，404/401 业务响应不误判为节点宕机", async () => {
    const env = { RECORD_URLS: "https://r1:9820,https://r2:9820" };
    const seen: string[] = [];
    const r404 = await fetchService(
      env,
      "record",
      (origin) => ({ url: `${origin}/_dleveldb/kv/get?key=missing` }),
      {
        fetcher: async (_env, url) => {
          seen.push(String(url));
          return new Response("not found", { status: 404 });
        },
      },
    );
    expect(r404.status).toBe(404);
    expect(seen).toHaveLength(1);

    seen.length = 0;
    const r503 = await fetchService(
      env,
      "record",
      (origin) => ({ url: `${origin}/_dleveldb/chord/ping` }),
      {
        fetcher: async (_env, url) => {
          const s = String(url);
          seen.push(s);
          return s.startsWith("https://r1") ? new Response("bad gw", { status: 502 }) : new Response("ok", { status: 200 });
        },
      },
    );
    expect(r503.status).toBe(200);
    expect(seen).toEqual(["https://r1:9820/_dleveldb/chord/ping", "https://r2:9820/_dleveldb/chord/ping"]);
  });
});
