/**
 * 滚动升级编排：按成员表逐台记下计划，本机执行排空、自检、恢复。
 * 其他机器要各自跑同一脚本，或由 neoagent 在那台上执行。
 * 用法：bun scripts/mos-rollout.ts
 */
import { spawnSync } from "node:child_process";
import { openClient, putRecord } from "../src/client.ts";
import { localNodeId } from "../src/node-identity.ts";
import { memberStore } from "../src/member-store.ts";
import { pullMemberTable } from "../src/membership.ts";
import { systemNamespace } from "../src/namespace.ts";

const root = import.meta.dir + "/..";
const { env } = await openClient(root);
const self = localNodeId(env);
const table = await pullMemberTable(memberStore(env), { version: 0, members: [] });
const plan = {
  at: Date.now(),
  self,
  members: table.members.filter((row) => row.status === "active").map((row) => row.id),
};
await putRecord(env, systemNamespace(env), "rollout/current", JSON.stringify(plan));
const local = spawnSync("bun", ["scripts/mos-upgrade.ts"], { cwd: root, encoding: "utf8" });
if (local.status !== 0) {
  console.error(local.stderr || local.stdout);
  process.exit(local.status ?? 1);
}
const others = plan.members.filter((id) => id !== self);
if (others.length) {
  console.log(`本机已升级。其余在册机器请各自执行 mos-upgrade：${others.join("、")}。计划在系统命名空间 rollout/current。`);
} else {
  console.log("本机已升级。成员表里没有其他在册机器。");
}
