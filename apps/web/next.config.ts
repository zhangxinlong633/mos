import type { NextConfig } from "next";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appDir = path.dirname(fileURLToPath(import.meta.url));
const monorepoRoot = path.resolve(appDir, "../..");

const nextConfig: NextConfig = {
  // 驾驶台 boot 绑定 DOM；Strict Mode 双挂载会漏绑或重复计时器。
  reactStrictMode: false,
  // Next 16 默认拦跨源访问 /_next；本机常用 127.0.0.1 打开。
  allowedDevOrigins: ["127.0.0.1", "localhost", "0.0.0.0"],
  // bun 把 next 装到仓库根 node_modules；Turbopack 需以 monorepo 根解析。
  turbopack: {
    root: monorepoRoot,
  },
  outputFileTracingRoot: monorepoRoot,
  // /api/* 与 /proxy/* 由 src/proxy.ts 在运行时按 GATEWAY_ORIGIN / MOS_TLS 动态转发，
  // 避免 next build 构建期把 http://127.0.0.1:9780 写死进 routes-manifest.json。
};

export default nextConfig;
