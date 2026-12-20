import { spawnSync } from "node:child_process";
import { availableParallelism, totalmem } from "node:os";

/** 工人声明的单机容量，不代表此刻空闲或已经预留的资源。 */
export type Capacity = { cpu: number; memoryMiB: number; gpu: number };
export type Resources = Partial<Capacity>;
const keys = ["cpu", "memoryMiB", "gpu"] as const;

export function validateResources(value: unknown): asserts value is Resources {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Object.keys(value).length) {
    throw new Error("resources 需要至少一项：cpu、memoryMiB、gpu。");
  }
  for (const [key, n] of Object.entries(value)) {
    if (!keys.some((k) => k === key) || !Number.isSafeInteger(n) || n < 1) {
      throw new Error(`resources.${key} 不合法，只支持 cpu、memoryMiB、gpu，值须为正整数。`);
    }
  }
}

export function hasResources(capacity: Capacity | undefined, need: Resources): boolean {
  return !!capacity && keys.every((key) => capacity[key] >= (need[key] ?? 0));
}

export function resourceText(value: Resources): string {
  return keys.filter((key) => value[key] !== undefined).map((key) => `${key}=${value[key]}`).join(" ");
}

export function hostCapacity(env = process.env): Capacity {
  function limit(key: string, detected?: number): number {
    const raw = env[key];
    if (raw === undefined) return detected ?? 0;
    const n = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || (detected !== undefined && (n < 1 || n > detected))) {
      throw new Error(`${key} 需要${detected === undefined ? "非负整数" : ` 1 到 ${detected} 之间的整数`}。`);
    }
    return n;
  }
  return {
    cpu: limit("MOS_CPU", availableParallelism()),
    memoryMiB: limit("MOS_MEMORY_MIB", Math.floor(totalmem() / 1048576)),
    gpu: gpuLimit(env.MOS_GPU, detectGpu()),
  };
}

function gpuLimit(raw: string | undefined, detected: number): number {
  if (raw === undefined) return detected;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n > detected) {
    throw new Error(`MOS_GPU 需要 0 到 ${detected} 之间的整数。`);
  }
  return n;
}

/** 本机实际能看到的 GPU 数。看不到就是 0，环境变量不能报得比这更大。 */
export function detectGpu(): number {
  const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: "utf8", timeout: 2000 });
  const smi = run("nvidia-smi", ["-L"]);
  if (smi.status === 0) return smi.stdout.split("\n").filter((line) => line.startsWith("GPU ")).length;
  return 0;
}
