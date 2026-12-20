/**
 * 组网常驻进程（up.sh 在 MOS_SEEDS 模式下拉起）：按版本号增量拉成员表，
 * 队列对端变了就改写 STARDUST_QUEUE_PEERS_FILE，stardust 下一轮重读时热切换。
 * 状态写在 var/run/mesh.json，mos-member list 会显示。
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { openClient } from "../src/client.ts";
import { memberStore } from "../src/member-store.ts";
import { pullMemberTable, type MemberTable } from "../src/membership.ts";
import { restartNeeded, saveKnownSeeds, writeQueuePeers } from "../src/mesh.ts";

const root = resolve(import.meta.dir, "..");
const { env } = await openClient(root);
const peersFile = process.env.STARDUST_QUEUE_PEERS_FILE || resolve(root, "var/run/queue-peers");
const statusFile = resolve(root, "var/run/mesh.json");
const seedsFile = resolve(root, "var/mesh/seeds.json");
const pollMs = Math.max(500, Number(process.env.MOS_MESH_POLL_MS) || 2000);
const store = memberStore(env);
let table: MemberTable | null = null;
let lastError = "";
let restart: string[] = [];

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

async function tick(): Promise<void> {
  try {
    const before = table?.version ?? -1;
    table = await pullMemberTable(store, table);
    if (lastError) log("成员表恢复可读");
    lastError = "";
    if (table.version !== before) {
      saveKnownSeeds(seedsFile, table.members);
      const changed = writeQueuePeers(peersFile, table.members);
      if (changed) log(`成员表版本 ${table.version}，队列对端改为 ${changed}`);
      const next = restartNeeded(env, table.members);
      if (next.join() !== restart.join()) for (const reason of next) log(`需要重启：${reason}`);
      restart = next;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message !== lastError) log(`成员表读不到，队列对端保持原样：${message}`);
    lastError = message;
  }
  writeFileSync(
    statusFile,
    JSON.stringify({ version: table?.version ?? null, peersFile, restart, error: lastError || null, at: Date.now() }),
  );
}

await tick();
setInterval(() => void tick(), pollMs);
