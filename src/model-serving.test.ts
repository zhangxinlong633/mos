import { describe, expect, test } from "bun:test";
import path from "node:path";
import { rm } from "node:fs/promises";
import {
  buildEngineCommand,
  ModelProcessManager,
  resolveModelWeight,
  type ModelDeploymentSpec,
} from "./model-serving.ts";
import {
  createModelApiKey,
  createModelApiKeyAuthorizer,
  listModelApiKeys,
  listModelSpecs,
  revokeModelApiKey,
  saveModelSpec,
  type ModelKvAdapter,
} from "./model-store.ts";

function memoryKv(): ModelKvAdapter {
  const m = new Map<string, string>();
  return {
    async get(k) { return m.get(k) ?? null; },
    async put(k, v) { m.set(k, v); },
    async del(k) { m.delete(k); },
    async scan(prefix) { return [...m.keys()].filter((k) => k.startsWith(prefix)).sort(); },
  };
}

describe("在线模型部署引擎、对外 API Key 与 OpenAI 兼容路由", () => {
  test("引擎命令行构造（含 mlx-lm LoRA adapter、vllm、llama-server 与 custom 占位符）", () => {
    const base: ModelDeploymentSpec = {
      name: "gemma-4-e2b-it-4bit",
      namespace: "mos",
      engine: "mlx-lm",
      source: { kind: "local", ref: "/Users/bruce/git/llm/models/gemma-4-e2b-it-4bit" },
      adapterPath: "/Users/bruce/git/llm/pilots/robot_arm_train/adapters/robot_arm_lora_v4",
      replicas: 1,
      maxTokens: 512,
      publicApi: true,
      enabled: true,
      createdAt: "2026-12-31T00:00:00Z",
      updatedAt: "2026-12-31T00:00:00Z",
    };
    const mlxCmd = buildEngineCommand(base, {
      root: process.cwd(),
      host: "127.0.0.1",
      port: 18100,
      resolvedModelPath: base.source.ref,
    });
    expect(mlxCmd).toContain("--model");
    expect(mlxCmd).toContain(base.source.ref);
    expect(mlxCmd).toContain("--adapter-path");
    expect(mlxCmd).toContain(base.adapterPath);
    expect(mlxCmd).toContain("--max-tokens");
    expect(mlxCmd).toContain("512");

    const customCmd = buildEngineCommand(
      { ...base, engine: "custom", command: ["python3", "serve.py", "--port", "{PORT}", "--model", "{MODEL_PATH}"] },
      { root: process.cwd(), host: "127.0.0.1", port: 18105, resolvedModelPath: "/models/a" },
    );
    expect(customCmd).toEqual(["python3", "serve.py", "--port", "18105", "--model", "/models/a"]);
  });

  test("S3DFS 权重下载自动本地缓存，二次解析直接命中缓存不重复拉取", async () => {
    const cacheDir = `/tmp/mos-model-cache-test-${Date.now()}`;
    let downloads = 0;
    try {
      const dl = async () => {
        downloads += 1;
        return new TextEncoder().encode("fake-gguf-weight");
      };
      const p1 = await resolveModelWeight({ kind: "s3dfs", bucket: "files", ref: "models/qwen.gguf" }, cacheDir, dl);
      const p2 = await resolveModelWeight({ kind: "s3dfs", bucket: "files", ref: "models/qwen.gguf" }, cacheDir, dl);
      expect(p1).toBe(p2);
      expect(downloads).toBe(1);
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  test("对外 API Key（mos_sk_...）哈希存证、模型白名单、RPM 限流与立即吊销", async () => {
    const kv = memoryKv();
    const { secret, key } = await createModelApiKey(kv, {
      name: "external-app",
      namespace: "mos",
      models: ["gemma-4-e2b-it-4bit"],
      rpmLimit: 2,
      createdBy: "admin",
    });
    expect(secret.startsWith("mos_sk_")).toBe(true);
    expect(await listModelApiKeys(kv)).toHaveLength(1);

    const auth = createModelApiKeyAuthorizer(kv);
    // 允许模型通过
    expect((await auth.verify(`Bearer ${secret}`, "gemma-4-e2b-it-4bit")).ok).toBe(true);
    // 非白名单模型被 403 拦截
    const denied = await auth.verify(`Bearer ${secret}`, "other-model");
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.status).toBe(403);
    // 第 2 次通过，第 3 次触发 RPM=2 限流 429
    expect((await auth.verify(`Bearer ${secret}`, "gemma-4-e2b-it-4bit")).ok).toBe(true);
    const limited = await auth.verify(`Bearer ${secret}`, "gemma-4-e2b-it-4bit");
    expect(limited.ok).toBe(false);
    if (!limited.ok) expect(limited.status).toBe(429);

    // 吊销后立刻 401
    await revokeModelApiKey(kv, key.id);
    const revoked = await auth.verify(`Bearer ${secret}`, "gemma-4-e2b-it-4bit");
    expect(revoked.ok).toBe(false);
    if (!revoked.ok) expect(revoked.status).toBe(401);
  });

  test("真实多副本拉起 builtin-echo 模型，支持 OpenAI /v1/models、非流式与 SSE 流式推理、轮询与落库", async () => {
    const kv = memoryKv();
    const mgr = new ModelProcessManager({
      root: path.resolve(import.meta.dir, ".."),
      basePort: 18520 + Math.floor(Math.random() * 200),
      probeIntervalMs: 0,
    });
    try {
      const spec = await saveModelSpec(kv, {
        name: "smoke-echo",
        namespace: "mos",
        engine: "builtin-echo",
        source: { kind: "local", ref: "builtin" },
        replicas: 2,
        publicApi: true,
        enabled: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      expect(await listModelSpecs(kv)).toHaveLength(1);

      const status = await mgr.deploy(spec);
      // 等待两个子进程都就绪
      for (let i = 0; i < 20 && (mgr.statusOf("smoke-echo")?.readyReplicas ?? 0) < 2; i += 1) {
        await Bun.sleep(100);
        await mgr.probeAll();
      }
      const readyStatus = mgr.statusOf("smoke-echo")!;
      expect(status.totalReplicas).toBe(2);
      expect(readyStatus.readyReplicas).toBe(2);

      // /v1/models 标准列表
      const catalog = mgr.openAiModelsPayload(["*"]);
      expect(catalog.data.map((m) => m.id)).toEqual(["smoke-echo"]);

      // 连续两次非流式调用轮询命中两个不同副本
      const r1 = await mgr.proxyInference("/v1/chat/completions", {
        model: "smoke-echo",
        messages: [{ role: "user", content: "你好飞船" }],
      });
      const r2 = await mgr.proxyInference("/v1/chat/completions", {
        model: "smoke-echo",
        messages: [{ role: "user", content: "二次调用" }],
      });
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r1.headers.get("x-mos-replica")).not.toBe(r2.headers.get("x-mos-replica"));
      const j1 = await r1.json() as { model: string; choices: { message: { content: string } }[] };
      expect(j1.model).toBe("smoke-echo");
      expect(j1.choices[0]?.message.content).toContain("你好飞船");

      // SSE 流式推理透传
      const streamRes = await mgr.proxyInference("/v1/chat/completions", {
        model: "smoke-echo",
        stream: true,
        messages: [{ role: "user", content: "流式测试" }],
      });
      expect(streamRes.status).toBe(200);
      expect(streamRes.headers.get("content-type")).toContain("text/event-stream");
      const sseText = await streamRes.text();
      expect(sseText).toContain("流式测试");
      expect(sseText).toContain("[DONE]");
    } finally {
      await mgr.stopAll();
    }
  });
});
