/**
 * 滚动升级编排：按成员表逐台推进状态机（排空 → 等空闲 → 升级自检 → 恢复领取），
 * 支持通过各节点网关 /api/rollout/node 远程编排，任一台失败立即熔断后续节点并执行回滚。
 * 用法：bun scripts/mos-rollout.ts [--status] [--local-only]
 */
import { spawnSync } from "node:child_process";
import { getRecord, listWorkers, openClient, putRecord, serviceOrigin } from "../src/client.ts";
import { localNodeId } from "../src/node-identity.ts";
import { memberStore } from "../src/member-store.ts";
import { pullMemberTable, type Member } from "../src/membership.ts";
import { systemNamespace } from "../src/namespace.ts";
import { createRolloutPlan, executeRollout, type RolloutPlan } from "../src/rollout.ts";
import { mosFetch, mosScheme } from "../src/tls-fetch.ts";

const root = import.meta.dir + "/..";
const { env, namespace } = await openClient(root);
const sys = systemNamespace(env);
const self = localNodeId(env);
const token = env.STARDUST_TOKEN ?? "";
const gatewayToken = env.MOS_GATEWAY_TOKEN?.trim() ?? "";
const gatewayPort = env.CLIENT_PORT ?? "9780";

if (process.argv.includes("--status")) {
  const raw = await getRecord(env, sys, "rollout/current");
  if (!raw) {
    console.log("当前没有滚动升级记录。");
    process.exit(0);
  }
  const plan = JSON.parse(raw) as RolloutPlan;
  console.log(`升级计划 ${plan.id}  状态=${plan.status}  发起=${plan.initiator}`);
  for (const n of plan.nodes) {
    console.log(`- ${n.id.padEnd(16)} ${n.state}${n.error ? ` (${n.error})` : ""}`);
  }
  process.exit(0);
}

const table = await pullMemberTable(memberStore(env), { version: 0, members: [] });
const activeMembers = table.members.filter((row) => row.status === "active");
const memberById = new Map<string, Member>(activeMembers.map((m) => [m.id, m]));
const activeIds = activeMembers.map((row) => row.id);
const localOnly = process.argv.includes("--local-only");
const ordered = localOnly
  ? (activeIds.includes(self) ? [self] : [])
  : (activeIds.includes(self) ? [self, ...activeIds.filter((id) => id !== self)] : activeIds);

if (!ordered.length) {
  console.log("成员表里没有在册节点，无需升级。");
  process.exit(0);
}

function remoteGatewayOrigin(nodeId: string): string | null {
  const m = memberById.get(nodeId);
  const addr = m?.addresses.record || m?.addresses.queue || m?.addresses.index;
  if (!addr) return null;
  const host = addr.split(":")[0];
  if (!host || host === "127.0.0.1" || host === "localhost") return null;
  return `${mosScheme(env)}://${host}:${gatewayPort}`;
}

async function callRemote(nodeId: string, action: string) {
  const origin = remoteGatewayOrigin(nodeId);
  if (!origin) throw new Error(`节点 ${nodeId} 没有可用的跨机网关地址`);
  const res = await mosFetch(env, `${origin}/api/rollout/node`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(gatewayToken ? { authorization: `Bearer ${gatewayToken}` } : {}),
    },
    body: JSON.stringify({ nodeId, action }),
  });
  const data = await res.json().catch(() => ({})) as { ok?: boolean; active?: number; error?: string };
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `远端节点 ${nodeId} 执行 ${action} 失败（HTTP ${res.status}）`);
  }
  return data;
}

async function setDrain(nodeId: string, on: boolean) {
  if (nodeId !== self) {
    await callRemote(nodeId, on ? "drain" : "undrain");
    return;
  }
  const res = await mosFetch(env, `${serviceOrigin(env, "stardust")}/v1/workers/${encodeURIComponent(nodeId)}/drain`, {
    method: on ? "POST" : "DELETE",
    headers: { authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(await res.text());
}

const planId = `rollout-${Date.now().toString(36)}`;
const plan = createRolloutPlan(planId, self, ordered);

const result = await executeRollout(plan, {
  hooks: {
    drain: (id, on) => setDrain(id, on),
    waitIdle: async (id) => {
      for (let i = 0; i < 60; i += 1) {
        if (id !== self) {
          const st = await callRemote(id, "idle");
          if ((st.active ?? 0) === 0) return;
        } else {
          const workers = await listWorkers(env);
          const w = workers.find((row) => row.id === id);
          if (!w || (w.active ?? 0) === 0) return;
        }
        await Bun.sleep(1000);
      }
      throw new Error(`等待节点 ${id} 空闲超时`);
    },
    upgrade: async () => {},
    verify: async (id) => {
      if (id !== self) {
        const res = await callRemote(id, "verify").catch(() => null);
        return Boolean(res?.ok);
      }
      const check = spawnSync("bun", ["scripts/task-storage-run.ts"], { cwd: root, encoding: "utf8" });
      return check.status === 0;
    },
    rollback: async (id) => {
      if (id !== self) await callRemote(id, "rollback").catch(() => {});
      console.error(`节点 ${id} 自检失败，已触发熔断回滚保护。`);
    },
  },
  savePlan: async (p) => {
    await putRecord(env, sys, "rollout/current", JSON.stringify(p));
    await putRecord(env, namespace, `rollout/${planId}`, JSON.stringify(p));
  },
});

if (result.status === "aborted") {
  console.error(`滚动升级已熔断中止（${planId}）。请检查 rollout/current 状态。`);
  process.exit(1);
}

console.log(`滚动升级完成（${planId}），共 ${result.nodes.length} 台全部通过自检。`);
