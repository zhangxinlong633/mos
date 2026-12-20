import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Member } from "./membership.ts";
import { readSeedTable, restartNeeded, writeQueuePeers } from "./mesh.ts";

const m = (id: string, zone?: string): Member => ({
  id,
  hostFingerprint: id,
  hostname: id,
  addresses: { queue: `${id}:9750` },
  roles: ["queue"],
  version: "v",
  joinedAt: 0,
  status: "active",
  updatedAt: 0,
  rev: 1,
  ...(zone ? { zone } : {}),
});

describe("组网", () => {
  test("种子都连不上：本机是种子就从空表起步，否则不拉起", async () => {
    const env = { RECORD_PORT: "1" };
    expect((await readSeedTable(env, ["127.0.0.1:1", "10.0.0.9:9820"], "10.0.0.9:9820")).members).toEqual([]);
    await expect(readSeedTable(env, ["127.0.0.1:1"], "10.0.0.9:9820")).rejects.toThrow(/种子都连不上/);
  });

  test("队列对端文件只在变化时改写", () => {
    const file = join(mkdtempSync(join(tmpdir(), "mesh-")), "queue-peers");
    expect(writeQueuePeers(file, [m("a")])).toBe("a=http://a:9750");
    expect(writeQueuePeers(file, [m("a")])).toBeNull();
    expect(writeQueuePeers(file, [m("b"), m("a")])).toBe("a=http://a:9750,b=http://b:9750");
    expect(readFileSync(file, "utf8")).toBe("a=http://a:9750,b=http://b:9750\n");
    expect(writeQueuePeers(file, [])).toBeNull();
  });

  test("起来时故障域不够、后来够了，提示要重启才开严格布局", () => {
    expect(restartNeeded({ MOS_STRICT_LAYOUT: "0" }, [m("a"), m("b")])).toEqual([]);
    expect(restartNeeded({ MOS_STRICT_LAYOUT: "0" }, [m("a"), m("b"), m("c")])).toHaveLength(1);
    expect(restartNeeded({ MOS_STRICT_LAYOUT: "0" }, [m("a", "r1"), m("b", "r1"), m("c", "r1")])).toEqual([]);
    expect(restartNeeded({ MOS_STRICT_LAYOUT: "1" }, [m("a"), m("b"), m("c")])).toEqual([]);
  });
});

describe("组网探活", () => {
  test("连不上记录节点的成员不写进对端，退役的不算跳过", async () => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("pong") });
    const up = { ...m("up"), addresses: { record: `127.0.0.1:${server.port}` } };
    const down = { ...m("down"), addresses: { record: "127.0.0.1:1" } };
    const gone = { ...m("gone"), status: "retired" as const, addresses: { record: "127.0.0.1:1" } };
    const { reachableMembers } = await import("./mesh.ts");
    const result = await reachableMembers({}, [up, down, gone]);
    expect(result.live.map((x) => x.id)).toEqual(["up"]);
    expect(result.skipped).toEqual(["down"]);
    server.stop(true);
  });
});

describe("记住见过的成员", () => {
  test("重启时拿上次见过的记录地址当种子，退役的不记", async () => {
    const { knownSeeds, saveKnownSeeds } = await import("./mesh.ts");
    const file = join(mkdtempSync(join(tmpdir(), "seeds-")), "mesh", "seeds.json");
    expect(knownSeeds(file)).toEqual([]);
    saveKnownSeeds(file, [
      { ...m("b"), addresses: { record: "10.0.0.2:9820" } },
      { ...m("a"), addresses: { record: "10.0.0.1:9820" } },
      { ...m("c"), status: "retired", addresses: { record: "10.0.0.3:9820" } },
    ]);
    expect(knownSeeds(file)).toEqual(["10.0.0.1:9820", "10.0.0.2:9820"]);
  });
});
