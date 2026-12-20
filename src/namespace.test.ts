import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadSystemEnv, mosNamespace, systemNamespace } from "./namespace.ts";

const roots: string[] = [];
const original = new Map<string, string | undefined>();

afterEach(async () => {
  for (const [key, value] of original) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  original.clear();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function rememberEnv(key: string): void {
  if (!original.has(key)) original.set(key, process.env[key]);
}

async function configRoot(system: string, local?: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "mos-namespace-"));
  roots.push(root);
  await mkdir(path.join(root, "config"));
  await writeFile(path.join(root, "config", "system.env"), system);
  if (local !== undefined) await writeFile(path.join(root, "config", "system.local.env"), local);
  return root;
}

describe("mosNamespace", () => {
  test("没配置时使用 mos，并去掉首尾空白", () => {
    expect(mosNamespace({})).toBe("mos");
    expect(mosNamespace({ MOS_NAMESPACE: "  team-a  " })).toBe("team-a");
  });

  test("拒绝可能越出命名空间的写法", () => {
    for (const name of ["Team", "team_a", "../team", "team/a", "a..b", "a".repeat(64)]) {
      expect(() => mosNamespace({ MOS_NAMESPACE: name })).toThrow("MOS_NAMESPACE");
    }
  });
});

describe("systemNamespace", () => {
  test("默认 mos-system，不能和业务命名空间相同，同样拒绝越界写法", () => {
    expect(systemNamespace({})).toBe("mos-system");
    expect(systemNamespace({ MOS_SYSTEM_NAMESPACE: "ops" })).toBe("ops");
    expect(() => systemNamespace({ MOS_SYSTEM_NAMESPACE: "mos" })).toThrow("不能和 MOS_NAMESPACE 相同");
    expect(() => systemNamespace({ MOS_SYSTEM_NAMESPACE: "../x" })).toThrow("MOS_SYSTEM_NAMESPACE");
  });
});

describe("loadSystemEnv", () => {
  test("单机配置覆盖公共配置，未覆盖的值继续保留", async () => {
    const root = await configRoot(
      "# 公共配置\nSTARDUST_API_PORT=9740\nRECORD_HOST=record.internal\n",
      "STARDUST_API_PORT=10000\nlocal-only=kept\n",
    );
    const env = await loadSystemEnv(root);
    expect(env.STARDUST_API_PORT).toBe("10000");
    expect(env.RECORD_HOST).toBe("record.internal");
    expect(env["local-only"]).toBe("kept");
  });

  test("进程环境只覆盖 Mos 组件配置，忽略无关变量", async () => {
    const root = await configRoot("MOS_NAMESPACE=file-ns\nRECORD_HOST=file-host\n");
    rememberEnv("MOS_NAMESPACE");
    rememberEnv("UNRELATED_SETTING");
    process.env.MOS_NAMESPACE = "process-ns";
    process.env.UNRELATED_SETTING = "ignored";
    const env = await loadSystemEnv(root);
    expect(env.MOS_NAMESPACE).toBe("process-ns");
    expect(env.RECORD_HOST).toBe("file-host");
    expect(env.UNRELATED_SETTING).toBeUndefined();
  });

  test("公共配置读取失败时不静默使用空配置", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mos-namespace-"));
    roots.push(root);
    await expect(loadSystemEnv(root)).rejects.toThrow("config/system.env");
  });
});
