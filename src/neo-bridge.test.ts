import { describe, expect, test } from "bun:test";
import path from "node:path";
import {
  cleanNeoId,
  neoApproveList,
  neoDoctor,
  neoGoalList,
  neoTelemetryJson,
  neoTelemetryProm,
} from "./neo-bridge.ts";

const root = path.resolve(import.meta.dir, "..");
const target = {
  neoBin: path.join(root, "deps/neoagent/neo"),
  neoConfig: path.join(root, "config/config.json5"),
  cwd: root,
};

describe("Mos ↔ 新版 NeoAgent C99 桥接层", () => {
  test("ID 校验拒绝路径穿越与非法字符", () => {
    expect(cleanNeoId("ticket-001")).toBe("ticket-001");
    expect(() => cleanNeoId("../etc/passwd")).toThrow();
    expect(() => cleanNeoId("bad id; rm -rf")).toThrow();
  });

  test("直连刚编译的新版 deps/neoagent/neo 执行 doctor / telemetry / approve / goal", async () => {
    const doc = await neoDoctor(target);
    expect(doc.ok).toBe(true);
    expect(doc.report?.healthy).toBe(true);
    expect(typeof doc.report?.release_id).toBe("string");

    const tel = await neoTelemetryJson(target);
    expect(tel.ok).toBe(true);
    expect(Array.isArray(tel.records)).toBe(true);

    const prom = await neoTelemetryProm(target);
    expect(prom).toContain("neo_model_intelligence_score");
    expect(prom).toContain("neo_model_effective_tier");

    const appr = await neoApproveList(target);
    expect(appr.ok).toBe(true);
    expect(Array.isArray(appr.tickets)).toBe(true);

    const goals = await neoGoalList(target);
    expect(goals.ok).toBe(true);
    expect(Array.isArray(goals.goals)).toBe(true);
  });
});
