// 输出本机各组件的拉起配置，供 up.sh eval。配置有误时报错退出，不拉起任何服务。
// 组网模式（MOS_SEEDS）先从种子读成员表，按表里的机器生成对端。
import { clusterLayout, parseSeeds } from "../src/cluster-config.ts";
import { resolve } from "node:path";
import { knownSeeds, reachableMembers, readSeedTable } from "../src/mesh.ts";
import { localNodeId } from "../src/node-identity.ts";

try {
  const env = process.env;
  const nodeId = localNodeId(env);
  let known: Awaited<ReturnType<typeof readSeedTable>>["members"] = [];
  let source = "";
  if (env.MOS_SEEDS?.trim()) {
    // 先试配置的种子，再试上次见过的成员（var/mesh/seeds.json，mos-mesh 写的）。
    const seeds = [...new Set([...parseSeeds(env.MOS_SEEDS, env.RECORD_PORT || "9820"), ...knownSeeds(resolve(import.meta.dir, "../var/mesh/seeds.json"))])];
    const self = `${env.MOS_ADVERTISE_HOST?.trim()}:${env.RECORD_PORT || "9820"}`;
    const read = await readSeedTable(env as Record<string, string>, seeds, self);
    const { live, skipped } = await reachableMembers(env as Record<string, string>, read.members.filter((m) => m.id !== nodeId));
    known = live;
    source = skipped.length > 0 ? `${read.source}（连不上、没写进对端：${skipped.join(",")}）` : read.source;
  }
  const { mode, vars } = clusterLayout(env, nodeId, known);
  const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
  console.log(`MOS_MODE=${mode}`);
  if (source) console.log(`MOS_MESH_SOURCE=${quote(source)}`);
  for (const [key, value] of Object.entries(vars)) console.log(`${key}=${quote(value)}`);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
