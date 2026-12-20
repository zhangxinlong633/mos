import { describe, expect, test } from "bun:test";
import { clusterLayout, parseCluster, parseSeeds, queuePeerList, withClusterDefaults } from "./cluster-config.ts";

const ports = {
  RECORD_PORT: "9820",
  S3DFS_API_PORT: "9000",
  S3DFS_INDEX_PORT: "9800",
  S3DFS_BLOCK_PORT: "9100",
  STARDUST_QUEUE_PORT: "9750",
};
const keys = { S3DFS_ACCESS_KEY: "ak", S3DFS_SECRET_KEY: "sk" };
const three = "a@10.0.0.1,b@10.0.0.2,c@10.0.0.3/rack-2";

describe("集群成员", () => {
  test("解析 编号@地址[/故障域]，故障域默认是编号", () => {
    expect(parseCluster(three)).toEqual([
      { id: "a", host: "10.0.0.1", zone: "a" },
      { id: "b", host: "10.0.0.2", zone: "b" },
      { id: "c", host: "10.0.0.3", zone: "rack-2" },
    ]);
  });

  test("拒绝回环地址、重复编号、重复地址和格式错误", () => {
    expect(() => parseCluster("a@127.0.0.1")).toThrow(/回环/);
    expect(() => parseCluster("a@localhost")).toThrow(/回环/);
    expect(() => parseCluster("a@0.0.0.0")).toThrow(/回环/);
    expect(() => parseCluster("a@10.0.0.1,a@10.0.0.2")).toThrow(/重复/);
    expect(() => parseCluster("a@10.0.0.1,b@10.0.0.1")).toThrow(/重复/);
    expect(() => parseCluster("10.0.0.1:9820")).toThrow(/编号@地址/);
  });
});

describe("拉起配置", () => {
  test("没有 MOS_CLUSTER 时保持单机原样", () => {
    const layout = clusterLayout({ ...ports }, "bruces-MBP");
    expect(layout.mode).toBe("single");
    expect(layout.vars).toMatchObject({
      MOS_SELF_HOST: "127.0.0.1",
      MOS_REC_NODE_ID: "node-1",
      MOS_REC_ADVERTISE: "127.0.0.1:9820",
      MOS_REC_PEERS: "",
      MOS_REC_REPLICAS: "1",
      MOS_IDX_NODE_ID: "index1",
      MOS_IDX_REPLICAS: "1",
      MOS_BLOCK_NODE_ID: "block1",
      MOS_BLOCK_NODES: "block1=127.0.0.1:9100",
      MOS_DATA_REPLICAS: "1",
      MOS_STRICT_LAYOUT: "0",
      MOS_QUEUE_BIND: "127.0.0.1",
      MOS_QUEUE_PEER_LIST: "bruces-MBP=http://127.0.0.1:9750",
    });
  });

  test("单机旧配置 MOS_PEERS 和 MOS_QUEUE_PEERS 继续生效", () => {
    const layout = clusterLayout({
      ...ports,
      MOS_PEERS: "10.0.0.2:9820",
      MOS_QUEUE_ADVERTISE: "http://10.0.0.1:9750",
      MOS_QUEUE_PEERS: "b=http://10.0.0.2:9750",
    }, "a");
    expect(layout.vars).toMatchObject({
      MOS_REC_PEERS: "10.0.0.2:9820",
      MOS_REC_REPLICAS: "3",
      MOS_QUEUE_PEER_LIST: "a=http://10.0.0.1:9750,b=http://10.0.0.2:9750",
    });
  });

  test("同一份 MOS_CLUSTER，各台只按自己的编号推出各组件配置", () => {
    const env = { ...ports, ...keys, MOS_CLUSTER: three };
    const b = clusterLayout(env, "b");
    expect(b.mode).toBe("cluster");
    expect(b.vars).toMatchObject({
      MOS_SELF_HOST: "10.0.0.2",
      MOS_REC_NODE_ID: "b",
      MOS_REC_ADVERTISE: "10.0.0.2:9820",
      MOS_REC_PEERS: "10.0.0.1:9820,10.0.0.3:9820",
      MOS_REC_REPLICAS: "3",
      MOS_IDX_NODE_ID: "b-index",
      MOS_IDX_ADVERTISE: "10.0.0.2:9800",
      MOS_IDX_PEERS: "10.0.0.1:9800,10.0.0.3:9800",
      MOS_IDX_REPLICAS: "3",
      MOS_INDEX_URLS: "http://10.0.0.2:9800",
      MOS_BLOCK_NODE_ID: "b",
      MOS_BLOCK_ADVERTISE: "10.0.0.2:9100",
      MOS_BLOCK_NODES: "a=10.0.0.1:9100@a,b=10.0.0.2:9100@b,c=10.0.0.3:9100@rack-2",
      MOS_DATA_REPLICAS: "3",
      MOS_STRICT_LAYOUT: "1",
      MOS_QUEUE_BIND: "10.0.0.2",
      MOS_QUEUE_PEER_LIST: "a=http://10.0.0.1:9750,b=http://10.0.0.2:9750,c=http://10.0.0.3:9750",
      MOS_TASK_S3_BASE: "http://10.0.0.2:9000",
    });
    const a = clusterLayout(env, "a");
    expect(a.vars.MOS_BLOCK_NODES).toBe(b.vars.MOS_BLOCK_NODES);
    expect(a.vars.MOS_QUEUE_PEER_LIST).toBe(b.vars.MOS_QUEUE_PEER_LIST);
  });

  test("两台时副本数为 2", () => {
    const layout = clusterLayout({ ...ports, ...keys, MOS_CLUSTER: "a@10.0.0.1,b@10.0.0.2" }, "a");
    expect(layout.vars.MOS_REC_REPLICAS).toBe("2");
    expect(layout.vars.MOS_DATA_REPLICAS).toBe("2");
  });

  test("多机配置有误时在拉起前说明", () => {
    expect(() => clusterLayout({ ...ports, ...keys, MOS_CLUSTER: three }, "z")).toThrow(/z 不在 MOS_CLUSTER/);
    expect(() => clusterLayout({ ...ports, MOS_CLUSTER: three }, "a")).toThrow(/S3DFS_ACCESS_KEY/);
    expect(() => clusterLayout({ ...ports, ...keys, MOS_CLUSTER: three, MOS_PEERS: "x:1" }, "a")).toThrow(/MOS_PEERS/);
    expect(() => clusterLayout({ ...ports, ...keys, MOS_CLUSTER: three, MOS_QUEUE_PEERS: "x=y" }, "a")).toThrow(/MOS_QUEUE_PEERS/);
  });
});

describe("客户端默认值", () => {
  test("多机时记录和任务里的 S3 地址用本机集群地址，已配置的不覆盖", () => {
    const env = withClusterDefaults({ ...ports, ...keys, MOS_CLUSTER: three, MOS_NODE_ID: "c" });
    expect(env.RECORD_HOST).toBe("10.0.0.3");
    expect(env.S3DFS_INDEX_HOST).toBe("10.0.0.3");
    expect(env.MOS_TASK_S3_BASE).toBe("http://10.0.0.3:9000");
    const kept = withClusterDefaults({ ...ports, ...keys, MOS_CLUSTER: three, MOS_NODE_ID: "c", RECORD_HOST: "10.9.9.9" });
    expect(kept.RECORD_HOST).toBe("10.9.9.9");
  });

  test("单机时不加任何默认值", () => {
    expect(withClusterDefaults({ ...ports })).toEqual({ ...ports });
  });
});

describe("自动组网", () => {
  const member = (id: string, host: string, status: "active" | "pending" | "retired" | "draining" = "active", zone?: string) => ({
    id,
    hostFingerprint: id,
    hostname: id,
    addresses: { record: `${host}:9820`, index: `${host}:9800`, block: `${host}:9100`, queue: `${host}:9750` },
    roles: ["block", "index", "queue", "record", "worker"] as ("block" | "index" | "queue" | "record" | "worker")[],
    version: "v",
    joinedAt: 0,
    status,
    updatedAt: 0,
    rev: 1,
    ...(zone ? { zone } : {}),
  });
  const base = { ...ports, ...keys, MOS_SEEDS: "10.0.0.1", MOS_ADVERTISE_HOST: "10.0.0.9" };

  test("种子写 主机[:端口]，端口默认本机记录端口", () => {
    expect(parseSeeds("10.0.0.1, 10.0.0.2:19820,10.0.0.1", "9820")).toEqual(["10.0.0.1:9820", "10.0.0.2:19820"]);
    expect(() => parseSeeds("http://10.0.0.1", "9820")).toThrow(/主机:端口/);
  });

  test("对端从成员表推出：退役的不算，待批的进存储环但不持有队列", () => {
    const known = [member("a", "10.0.0.1"), member("b", "10.0.0.2", "pending"), member("c", "10.0.0.3", "retired")];
    const { mode, vars } = clusterLayout(base, "n9", known);
    expect(mode).toBe("mesh");
    expect(vars.MOS_REC_PEERS).toBe("10.0.0.1:9820,10.0.0.2:9820");
    expect(vars.MOS_IDX_PEERS).toBe("10.0.0.1:9800,10.0.0.2:9800");
    expect(vars.MOS_BLOCK_NODES).toBe("n9=10.0.0.9:9100@n9,a=10.0.0.1:9100@a,b=10.0.0.2:9100@b");
    expect(vars.MOS_QUEUE_PEER_LIST).toBe("a=http://10.0.0.1:9750,n9=http://10.0.0.9:9750");
    expect(vars.MOS_STRICT_LAYOUT).toBe("1");
    expect(vars.MOS_REC_REPLICAS).toBe("3");
  });

  test("第一台只有自己：没有对端，故障域不够时不开严格布局", () => {
    const { vars } = clusterLayout({ ...base, MOS_SEEDS: "10.0.0.9" }, "n9", []);
    expect(vars.MOS_REC_PEERS).toBe("");
    expect(vars.MOS_STRICT_LAYOUT).toBe("0");
    expect(vars.MOS_QUEUE_PEER_LIST).toBe("n9=http://10.0.0.9:9750");
  });

  test("要有广播地址，不要回环，不和 MOS_CLUSTER 同时配", () => {
    expect(() => clusterLayout({ ...ports, ...keys, MOS_SEEDS: "10.0.0.1" }, "n9")).toThrow(/MOS_ADVERTISE_HOST/);
    expect(() => clusterLayout({ ...base, MOS_ADVERTISE_HOST: "127.0.0.1" }, "n9")).toThrow(/回环/);
    expect(clusterLayout({ ...base, MOS_ADVERTISE_HOST: "127.0.0.1", MOS_ALLOW_LOOPBACK: "1" }, "n9").mode).toBe("mesh");
    expect(() => clusterLayout({ ...base, MOS_CLUSTER: three }, "a")).toThrow(/只能配一个/);
  });

  test("客户端在组网模式下连本机广播地址", () => {
    expect(withClusterDefaults({ ...base, MOS_NODE_ID: "n9" }).RECORD_HOST).toBe("10.0.0.9");
  });

  test("队列对端只要在册和排空中的", () => {
    expect(queuePeerList([member("b", "h2", "draining"), member("a", "h1"), member("c", "h3", "pending")])).toBe(
      "a=http://h1:9750,b=http://h2:9750",
    );
  });

  test("开了传输加密时对端和索引地址用 https", () => {
    const { vars } = clusterLayout({ ...base, MOS_TLS: "1" }, "n9", [member("a", "10.0.0.1")]);
    expect(vars.MOS_QUEUE_PEER_LIST).toBe("a=https://10.0.0.1:9750,n9=https://10.0.0.9:9750");
    expect(vars.MOS_INDEX_URLS).toBe("https://10.0.0.9:9800");
    expect(vars.MOS_TASK_S3_BASE).toBe("https://10.0.0.9:9000");
  });
});
