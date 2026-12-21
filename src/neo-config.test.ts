import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import JSON5 from "json5";

const config = JSON5.parse(readFileSync(resolve(import.meta.dir, "../config/config.json5"), "utf8")) as {
  capability_matrix?: { commands?: { name?: string; parameters?: any; timeout_sec?: number }[] };
  dags?: { name?: string; requires?: string[]; steps?: { tool?: string }[] }[];
};

test("Neo 配置给任务与系统控制明确参数契约", () => {
  const commands = new Map((config.capability_matrix?.commands ?? []).map((row) => [row.name, row]));
  const operate = commands.get("mos_operate");
  expect(operate?.parameters?.properties?.op?.enum).toEqual(expect.arrayContaining(["wait", "result", "log"]));
  expect(operate?.timeout_sec).toBe(90);
  const system = commands.get("mos_system");
  expect(system?.parameters?.properties?.action?.enum).toEqual(expect.arrayContaining(["capacity", "usage", "backup", "upgrade_self"]));
  expect(system?.timeout_sec).toBe(180);
});

test("系统快照 DAG 只用已声明能力", () => {
  const commands = new Set((config.capability_matrix?.commands ?? []).map((row) => row.name));
  const dag = (config.dags ?? []).find((row) => row.name === "system_snapshot");
  expect(dag).toBeTruthy();
  for (const name of dag?.requires ?? []) expect(commands.has(name)).toBe(true);
  for (const step of dag?.steps ?? []) expect(commands.has(step.tool ?? "")).toBe(true);
});
