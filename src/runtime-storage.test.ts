import { describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import path from "node:path";
import { ReplicaRuntime, type ReplicaServiceSpec } from "./replica-runtime.ts";
import { prepareArtifactFromS3, sha256Hex, type S3StorageAdapter } from "./runtime-storage.ts";

function createMemoryS3() {
  const objects = new Map<string, Uint8Array>();
  let gets = 0;
  let puts = 0;
  const adapter: S3StorageAdapter = {
    async getBytes(bucket, key) {
      gets += 1;
      return objects.get(`${bucket}/${key}`) ?? null;
    },
    async putBytes(bucket, key, bytes) {
      puts += 1;
      objects.set(`${bucket}/${key}`, new Uint8Array(bytes));
    },
  };
  return {
    adapter,
    objects,
    stats: () => ({ gets, puts }),
  };
}

/** 一个完全不写 S3 SDK 的普通业务程序：只按本地目录读写 $MOS_STATE_DIR/counter.json */
const STATEFUL_COUNTER_APP = `
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";

const port = Number(process.env.PORT || "19500");
const host = process.env.HOST || "127.0.0.1";
const stateDir = process.env.MOS_STATE_DIR || ".";
const file = path.join(stateDir, "counter.json");

function loadCount() {
  if (!existsSync(file)) return 0;
  try { return Number(JSON.parse(readFileSync(file, "utf8")).count || 0); } catch { return 0; }
}
let count = loadCount();

const srv = Bun.serve({
  hostname: host,
  port,
  fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/health") return Response.json({ ok: true, count });
    if (url.pathname === "/count") return Response.json({ count });
    if (url.pathname === "/inc" && req.method === "POST") {
      count += 1;
      writeFileSync(file, JSON.stringify({ count }));
      return Response.json({ count });
    }
    return new Response("not found", { status: 404 });
  },
});
process.on("SIGTERM", () => {
  writeFileSync(file, JSON.stringify({ count }));
  srv.stop(true);
  process.exit(0);
});
`;

describe("S3DFS 程序包分发 (artifact) 与跨机无感状态迁移 (state)", () => {
  test("程序包支持 SHA-256 强校验与本地缓存复用（零重复下载）", async () => {
    const s3 = createMemoryS3();
    const tmp = `/tmp/mos-art-unit-${Date.now()}`;
    const bytes = new TextEncoder().encode("console.log('hello');");
    const expectedSha = sha256Hex(bytes);
    await s3.adapter.putBytes("files", "apps/hello.ts", bytes);

    try {
      // 错误 SHA-256 直接拒绝
      await expect(
        prepareArtifactFromS3({ bucket: "files", key: "apps/hello.ts", sha256: "0".repeat(64) }, tmp, s3.adapter),
      ).rejects.toThrow(/SHA-256/);

      const first = await prepareArtifactFromS3({ bucket: "files", key: "apps/hello.ts", sha256: expectedSha }, tmp, s3.adapter);
      expect(first.cached).toBe(false);
      expect(first.sha256).toBe(expectedSha);
      const getsAfterFirst = s3.stats().gets;

      const second = await prepareArtifactFromS3({ bucket: "files", key: "apps/hello.ts", sha256: expectedSha }, tmp, s3.adapter);
      expect(second.cached).toBe(true);
      expect(second.entryFile).toBe(first.entryFile);
      expect(s3.stats().gets).toBe(getsAfterFirst);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test("真进程端到端：程序包与状态全存 S3DFS → 节点 A 运行写入状态并停机回存 → 全新空白节点 B 拉起自动恢复状态续跑", async () => {
    const s3 = createMemoryS3();
    const appBytes = new TextEncoder().encode(STATEFUL_COUNTER_APP);
    const appSha = sha256Hex(appBytes);
    await s3.adapter.putBytes("files", "apps/counter-app.ts", appBytes);

    const tmpRoot = `/tmp/mos-s3state-e2e-${Date.now()}`;
    const base = 19550 + Math.floor(Math.random() * 200);
    const root = path.resolve(import.meta.dir, "..");

    const spec: ReplicaServiceSpec = {
      name: "stateful-counter",
      namespace: "mos",
      command: [process.execPath || "bun", "{ARTIFACT_FILE}"],
      artifact: { bucket: "files", key: "apps/counter-app.ts", sha256: appSha },
      state: { bucket: "files", key: "state/stateful-counter/snapshot.tar.gz", syncIntervalSec: 0 },
      replicas: 1,
      health: { path: "/health", failThreshold: 1 },
      routePrefix: "/svc/stateful-counter",
      stripPrefix: true,
      publicApi: true,
      enabled: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const rtA = new ReplicaRuntime({
      root,
      basePort: base,
      maxPort: base + 10,
      probeIntervalMs: 0,
      storage: s3.adapter,
      artifactCacheDir: path.join(tmpRoot, "nodeA-art"),
      stateRootDir: path.join(tmpRoot, "nodeA-state"),
    });
    const rtB = new ReplicaRuntime({
      root,
      basePort: base + 20,
      maxPort: base + 30,
      probeIntervalMs: 0,
      storage: s3.adapter,
      artifactCacheDir: path.join(tmpRoot, "nodeB-art"),
      stateRootDir: path.join(tmpRoot, "nodeB-state"),
    });

    try {
      // 1. 空白节点 A 从 S3DFS 拉程序包启动并递增 3 次计数
      const viewA = await rtA.apply(spec);
      expect(viewA.readyReplicas).toBe(1);
      expect(viewA.storage?.artifactSha256).toBe(appSha);
      expect(viewA.storage?.stateRestored).toBe(false);

      for (let i = 1; i <= 3; i += 1) {
        const res = await rtA.proxyHttp(new Request("http://localhost/svc/stateful-counter/inc", { method: "POST" }), "/svc/stateful-counter/inc");
        expect(res?.status).toBe(200);
        expect((await res!.json() as { count: number }).count).toBe(i);
      }

      // 2. 节点 A 停机：自动把 $MOS_STATE_DIR 打包回存至 S3DFS
      await rtA.stopAll();
      expect(s3.objects.has("files/state/stateful-counter/snapshot.tar.gz")).toBe(true);

      // 3. 全新空白节点 B（不同本地目录，零本地历史）启动：自动从 S3DFS 恢复程序包与 count=3 状态！
      const viewB = await rtB.apply(spec);
      expect(viewB.readyReplicas).toBe(1);
      expect(viewB.storage?.stateRestored).toBe(true);

      const getRes = await rtB.proxyHttp(new Request("http://localhost/svc/stateful-counter/count"), "/svc/stateful-counter/count");
      expect(getRes?.status).toBe(200);
      expect((await getRes!.json() as { count: number }).count).toBe(3);

      // 节点 B 继续递增到 4，并验证手动 checkpoint 去重（有变更上传、无变更跳过）
      const incRes = await rtB.proxyHttp(new Request("http://localhost/svc/stateful-counter/inc", { method: "POST" }), "/svc/stateful-counter/inc");
      expect((await incRes!.json() as { count: number }).count).toBe(4);
      const ck1 = await rtB.checkpointNow("stateful-counter");
      expect(ck1.uploaded).toBe(true);
      const ck2 = await rtB.checkpointNow("stateful-counter");
      expect(ck2.uploaded).toBe(false);
    } finally {
      await rtA.stopAll();
      await rtB.stopAll();
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });
});
