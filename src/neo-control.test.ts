import { expect, test } from "bun:test";
import { planSystemControl } from "./neo-control.ts";

test("系统控制只生成固定脚本和参数", () => {
  expect(planSystemControl({ action: "capacity" }, { namespace: "mos" })).toMatchObject({
    script: "scripts/mos-scale.ts",
    args: [],
    need: "read",
  });
  expect(planSystemControl({ action: "quota_set", namespace: "team-a", concurrent: 4, storageMiB: 512 }, { namespace: "mos" }))
    .toMatchObject({
      script: "scripts/mos-quota.ts",
      args: ["set", "team-a", "concurrent=4", "storageMiB=512"],
      need: "ops",
      audit: true,
    });
  expect(planSystemControl({ action: "logs", job: "job_abc-1", query: "错误" }, { namespace: "mos" }).args)
    .toEqual(["job_abc-1", "错误"]);
});

test("系统控制不允许任意脚本、路径和越界命名空间", () => {
  expect(() => planSystemControl({ action: "sudo", script: "rm" }, { namespace: "mos" })).toThrow(/不认识/);
  expect(() => planSystemControl({ action: "logs", job: "../etc/passwd" }, { namespace: "mos" })).toThrow(/job/);
  expect(() => planSystemControl({ action: "capacity", namespace: "other" }, { namespace: "mos" })).toThrow(/入口命名空间/);
  expect(() => planSystemControl({ action: "quota_set", concurrent: -1 }, { namespace: "mos" })).toThrow(/concurrent/);
});

test("授权写入要求完整主体和角色", () => {
  expect(planSystemControl({ action: "grant_set", subject: "alice", namespace: "team-a", role: "提交者" }, { namespace: "mos" }))
    .toMatchObject({ namespace: "mos", args: ["set", "alice", "team-a", "submit"], need: "ops", audit: true });
  expect(planSystemControl({ action: "grant_list" }, { namespace: "mos" })).toMatchObject({ need: "ops" });
  expect(() => planSystemControl({ action: "grant_set", subject: "bad subject", role: "ops" }, { namespace: "mos" })).toThrow(/主体/);
});
