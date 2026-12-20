import { describe, expect, test } from "bun:test";
import {
  HEAD_KEY,
  MemberConflictError,
  changeMember,
  decideCapacity,
  decideJoin,
  decideStatus,
  logKey,
  memberKey,
  pullMemberTable,
  readMemberTable,
  type JoinInput,
  type VersionedStore,
} from "./membership.ts";

/** 内存里的条件写入，每次调用让出一次事件循环，好让并发交错。 */
class MemoryStore implements VersionedStore {
  data = new Map<string, { body: string; version: string }>();
  gets = 0;
  failPutsOn: ((key: string) => boolean) | null = null;
  private seq = 0;

  async get(key: string) {
    this.gets += 1;
    await Promise.resolve();
    return this.data.get(key) ?? null;
  }

  async putIf(key: string, body: string, expect: string | null) {
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 2));
    if (this.failPutsOn?.(key)) throw new Error(`写 ${key} 失败`);
    const cur = this.data.get(key);
    if (expect === null ? cur !== undefined : cur?.version !== expect) return false;
    this.seq += 1;
    this.data.set(key, { body, version: `v${this.seq}` });
    return true;
  }

  async scan(prefix: string, maxKeys: number) {
    return [...this.data.keys()].filter((key) => key.startsWith(prefix)).sort().slice(0, maxKeys);
  }
}

function joinInput(id: string, extra: Partial<JoinInput> = {}): JoinInput {
  return {
    id,
    hostFingerprint: `fp-${id}`,
    hostname: `${id}.lan`,
    addresses: { record: `${id}.lan:9820` },
    roles: ["worker", "record"],
    version: "abc123",
    approved: true,
    now: 1000,
    ...extra,
  };
}

function join(store: VersionedStore, id: string, extra: Partial<JoinInput> = {}) {
  return changeMember(store, id, (cur) => decideJoin(cur, joinInput(id, extra)), () => 2000);
}

describe("登记", () => {
  test("首次登记在册、版本号从 1 开始，重复登记不改版本", async () => {
    const store = new MemoryStore();
    const first = await join(store, "n1");
    expect(first).toMatchObject({ changed: true, version: 1 });
    expect(first.member).toMatchObject({ status: "active", rev: 1, roles: ["record", "worker"], joinedAt: 1000 });

    const again = await join(store, "n1");
    expect(again).toMatchObject({ changed: false, version: 1 });
  });

  test("未批准的机器是待批，之后带着批准再登记就在册", async () => {
    const store = new MemoryStore();
    expect((await join(store, "n1", { approved: false })).member?.status).toBe("pending");
    expect((await join(store, "n1")).member?.status).toBe("active");
  });

  test("同一台机器换了节点密钥，重新登记会更新公钥并涨版本", async () => {
    const store = new MemoryStore();
    await join(store, "n1", { publicKey: "k1" });
    const again = await join(store, "n1", { publicKey: "k2" });
    expect(again).toMatchObject({ changed: true, version: 2 });
    expect(again.member?.publicKey).toBe("k2");
  });

  test("同一编号换了主机指纹被拒绝，并说明谁占着", async () => {
    const store = new MemoryStore();
    await join(store, "n1");
    const err = await join(store, "n1", { hostFingerprint: "fp-other", hostname: "other.lan" }).catch((e) => e);
    expect(err).toBeInstanceOf(MemberConflictError);
    expect(String(err.message)).toContain("n1.lan");
    expect((await readMemberTable(store)).version).toBe(1);
  });

  test("退役后的编号可以被另一台机器重新登记", async () => {
    const store = new MemoryStore();
    await join(store, "n1");
    await changeMember(store, "n1", (cur) => decideStatus(cur, "n1", "retired"));
    const rejoin = await join(store, "n1", { hostFingerprint: "fp-other", now: 5000 });
    expect(rejoin.member).toMatchObject({ status: "active", hostFingerprint: "fp-other", joinedAt: 5000 });
  });
});

describe("并发", () => {
  test("40 台同时登记，版本号连续、成员和日志一条不少", async () => {
    const store = new MemoryStore();
    const ids = Array.from({ length: 40 }, (_, i) => `n${String(i).padStart(2, "0")}`);
    await Promise.all(ids.map((id) => join(store, id)));
    const table = await readMemberTable(store);
    expect(table.version).toBe(40);
    expect(table.members.map((m) => m.id)).toEqual(ids);
    expect(new Set(table.members.map((m) => m.rev)).size).toBe(40);
    for (let v = 1; v <= 40; v += 1) expect(store.data.has(logKey(v))).toBe(true);
  });

  test("同一成员被并发改状态，最终状态和最后一次提交一致", async () => {
    const store = new MemoryStore();
    await join(store, "n1");
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        changeMember(store, "n1", (cur) => {
          const to = i % 2 === 0 ? "draining" : "active";
          return cur?.status === to ? null : decideStatus(cur, "n1", to);
        }),
      ),
    );
    const head = JSON.parse(store.data.get(HEAD_KEY)!.body);
    const table = await readMemberTable(store);
    expect(table.members[0].status).toBe(head.member.status);
    expect(table.members[0].rev).toBe(head.version);
  });
});

describe("写入者中途退出", () => {
  test("提交后没来得及落 member 和 log，读者照样看到，下一个写入者补齐", async () => {
    const store = new MemoryStore();
    await join(store, "n1");
    store.failPutsOn = (key) => key !== HEAD_KEY;
    const crashed = await join(store, "n2");
    expect(crashed.changed).toBe(true);
    expect(store.data.has(memberKey("n2"))).toBe(false);
    expect(store.data.has(logKey(2))).toBe(false);

    const seen = await readMemberTable(store);
    expect(seen).toMatchObject({ version: 2 });
    expect(seen.members.map((m) => m.id)).toEqual(["n1", "n2"]);

    store.failPutsOn = null;
    await join(store, "n3");
    expect(store.data.has(memberKey("n2"))).toBe(true);
    expect(store.data.has(logKey(2))).toBe(true);
  });
});

describe("增量拉取", () => {
  test("版本没变只读一次，落后几条就读几条日志，结果和整表一致", async () => {
    const store = new MemoryStore();
    await join(store, "n1");
    await join(store, "n2");
    const cached = await pullMemberTable(store, null);
    expect(cached.version).toBe(2);

    store.gets = 0;
    expect(await pullMemberTable(store, cached)).toBe(cached);
    expect(store.gets).toBe(1);

    await join(store, "n3");
    await changeMember(store, "n1", (cur) => decideStatus(cur, "n1", "draining"));
    await join(store, "n4");
    store.gets = 0;
    const pulled = await pullMemberTable(store, cached);
    expect(store.gets).toBe(3);
    expect(pulled).toEqual(await readMemberTable(store));
    expect(pulled.members.find((m) => m.id === "n1")?.status).toBe("draining");
  });

  test("日志有缺口时整表重读", async () => {
    const store = new MemoryStore();
    await join(store, "n1");
    const cached = await pullMemberTable(store, null);
    await join(store, "n2");
    await join(store, "n3");
    store.data.delete(logKey(2));
    expect(await pullMemberTable(store, cached)).toEqual(await readMemberTable(store));
  });
});

describe("核定容量", () => {
  const big = { cpu: 8, memoryMiB: 16384, gpu: 8 };
  test("首次登记记下探测值；之后改了探测值也不动核定值，只更新上报值", async () => {
    const store = new MemoryStore();
    expect((await join(store, "g1", { reportedCapacity: { cpu: 8, memoryMiB: 16384, gpu: 0 } })).member?.capacity).toEqual({
      cpu: 8,
      memoryMiB: 16384,
      gpu: 0,
    });
    const again = await join(store, "g1", { reportedCapacity: big });
    expect(again.member?.capacity).toEqual({ cpu: 8, memoryMiB: 16384, gpu: 0 });
    expect(again.member?.reportedCapacity).toEqual(big);
  });

  test("运维只能下调；accept 接受最近一次探测值", async () => {
    const store = new MemoryStore();
    await join(store, "g1", { reportedCapacity: big });
    const lowered = await changeMember(store, "g1", (c) => decideCapacity(c, "g1", { gpu: 4 }));
    expect(lowered.member?.capacity).toEqual({ cpu: 8, memoryMiB: 16384, gpu: 4 });
    await expect(changeMember(store, "g1", (c) => decideCapacity(c, "g1", { gpu: 9 }))).rejects.toThrow("只能下调");
    const accepted = await changeMember(store, "g1", (c) => decideCapacity(c, "g1", "accept"));
    expect(accepted.member?.capacity).toEqual(big);
    expect((await changeMember(store, "g1", (c) => decideCapacity(c, "g1", "accept"))).changed).toBe(false);
  });
});

describe("状态流转", () => {
  test("在册可以排空、排空可以恢复，待批不能直接排空，不存在的成员报错", async () => {
    const store = new MemoryStore();
    await join(store, "n1");
    expect((await changeMember(store, "n1", (c) => decideStatus(c, "n1", "draining"))).member?.status).toBe("draining");
    expect((await changeMember(store, "n1", (c) => decideStatus(c, "n1", "active"))).member?.status).toBe("active");
    expect((await changeMember(store, "n1", (c) => decideStatus(c, "n1", "active"))).changed).toBe(false);

    await join(store, "n2", { approved: false });
    await expect(changeMember(store, "n2", (c) => decideStatus(c, "n2", "draining"))).rejects.toThrow("待批");
    await expect(changeMember(store, "nx", (c) => decideStatus(c, "nx", "retired"))).rejects.toThrow("没有 nx");
  });
});
