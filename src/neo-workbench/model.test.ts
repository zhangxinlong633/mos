import { describe, expect, test } from "bun:test";
import { pickModelConfig, redactModel } from "./model.ts";

describe("pickModelConfig", () => {
  test("从 neo 配置结构里取模型", () => {
    const cfg = pickModelConfig({
      model: {
        provider: "deepseek",
        base_url: "https://api.deepseek.com/v1/",
        name: "deepseek-chat",
        api_key: "sk-test",
        max_tokens: 4096,
        temperature: 0.2,
      },
    });
    expect(cfg.baseUrl).toBe("https://api.deepseek.com/v1");
    expect(cfg.name).toBe("deepseek-chat");
    expect(cfg.apiKey).toBe("sk-test");
    expect(cfg.maxTokens).toBe(4096);
    expect(cfg.temperature).toBe(0.2);
  });

  test("缺字段时给默认值", () => {
    const cfg = pickModelConfig({});
    expect(cfg.baseUrl).toBe("");
    expect(cfg.name).toBe("");
    expect(cfg.apiKey).toBe("");
    expect(cfg.maxTokens).toBeGreaterThan(0);
  });

  test("数值容错", () => {
    const cfg = pickModelConfig({ model: { max_tokens: "2048", temperature: "0.7" } });
    expect(cfg.maxTokens).toBe(2048);
    expect(cfg.temperature).toBe(0.7);
  });
});

describe("redactModel", () => {
  test("不把密钥发给前端", () => {
    const safe = redactModel({
      baseUrl: "https://x/v1",
      name: "m",
      apiKey: "sk-secret",
      maxTokens: 100,
      temperature: 0.1,
    });
    expect(safe).toEqual({ baseUrl: "https://x/v1", name: "m", maxTokens: 100, temperature: 0.1, configured: true });
    expect(JSON.stringify(safe)).not.toContain("sk-secret");
  });

  test("没配密钥时标记未配置", () => {
    const safe = redactModel({ baseUrl: "", name: "", apiKey: "", maxTokens: 1, temperature: 0 });
    expect(safe.configured).toBe(false);
  });
});
