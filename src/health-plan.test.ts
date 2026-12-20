import { expect, test } from "bun:test";
import { healthPlan } from "./health-plan.ts";

test("文件业务慢且核实失败时，建议先查存储", () => {
  const plan = healthPlan({ recordOk: true, storageOk: true, taskOk: true, queueOk: true, verifyFailed: 3, storageSlow: true });
  expect(plan.ok).toBe(false);
  expect(plan.summary).toMatch(/文件业务/);
});
