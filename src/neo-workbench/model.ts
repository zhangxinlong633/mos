/**
 * 模型配置读取。
 *
 * 代码开发走 OpenAI 兼容接口，用的就是 neo 那份 model 配置
 * （本机 `.neo/config.json5`，入库的 `config/config.json5` 只有占位）。
 * 密钥只留在服务端，绝不下发给浏览器。
 */

export type ModelConfig = {
  baseUrl: string;
  name: string;
  apiKey: string;
  maxTokens: number;
  temperature: number;
};

export type SafeModelConfig = {
  baseUrl: string;
  name: string;
  maxTokens: number;
  temperature: number;
  configured: boolean;
};

function num(value: unknown, fallback: number): number {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : fallback;
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 从整份 neo 配置里取出模型段，字段名按 config.json5 的下划线风格。 */
export function pickModelConfig(config: unknown): ModelConfig {
  const root = (config && typeof config === "object" ? config : {}) as Record<string, unknown>;
  const model = (root.model && typeof root.model === "object" ? root.model : {}) as Record<string, unknown>;
  return {
    baseUrl: str(model.base_url).replace(/\/+$/, ""),
    name: str(model.name),
    apiKey: str(model.api_key),
    maxTokens: Math.max(1, Math.floor(num(model.max_tokens, 4096))),
    temperature: num(model.temperature, 0.2),
  };
}

export function redactModel(config: ModelConfig): SafeModelConfig {
  return {
    baseUrl: config.baseUrl,
    name: config.name,
    maxTokens: config.maxTokens,
    temperature: config.temperature,
    configured: Boolean(config.baseUrl && config.name && config.apiKey),
  };
}

/** 调模型时需要的就绪检查；缺什么就说缺什么。 */
export function modelReady(config: ModelConfig): string | null {
  if (!config.baseUrl) return "模型配置缺少 base_url";
  if (!config.name) return "模型配置缺少 name";
  if (!config.apiKey) return "模型配置缺少 api_key（本机 .neo/config.json5）";
  return null;
}
