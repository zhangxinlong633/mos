import { describe, expect, test } from "bun:test";
import { evaluatePreflight } from "./preflight.ts";

describe("上线门禁预检", () => {
  test("单机模式下核心服务正常且无丢失对象即可通过，未开安全开关只报警告", () => {
    const report = evaluatePreflight({
      mode: "local",
      env: { STARDUST_TOKEN: "local" },
      recordOk: true,
      s3dfsOk: true,
      s3dfsLost: 0,
      stardustOk: true,
      aliveWorkers: 1,
      maxSkewMs: 120,
    });
    expect(report.ready).toBe(true);
    expect(report.blockers).toBe(0);
    expect(report.warnings).toBeGreaterThan(0);
  });

  test("生产模式下缺少节点认证、双向 TLS、授权、登录或成员不足 3 台会被阻塞", () => {
    const report = evaluatePreflight({
      mode: "prod",
      env: { STARDUST_TOKEN: "secret" },
      recordOk: true,
      s3dfsOk: true,
      s3dfsLost: 0,
      stardustOk: true,
      aliveWorkers: 3,
      memberCount: 2,
      maxSkewMs: 8000,
    });
    expect(report.ready).toBe(false);
    expect(report.blockers).toBeGreaterThanOrEqual(5);
  });

  test("生产模式全量安全开关开启且健康时通过", () => {
    const report = evaluatePreflight({
      mode: "prod",
      env: {
        STARDUST_TOKEN: "secret",
        MOS_NODE_CA: "pub-key",
        MOS_TLS: "1",
        MOS_AUTHZ: "1",
        MOS_LOGIN: "1",
        MOS_SESSION_SECRET: "session-secret",
        MOS_GATEWAY_TOKEN: "gw-secret",
      },
      recordOk: true,
      s3dfsOk: true,
      s3dfsLost: 0,
      stardustOk: true,
      aliveWorkers: 3,
      memberCount: 3,
      maxSkewMs: 250,
      tlsDaysLeft: 25,
    });
    expect(report.ready).toBe(true);
    expect(report.blockers).toBe(0);
    expect(report.warnings).toBe(0);
  });

  test("生产模式下缺网关令牌、仍用默认 STARDUST_TOKEN 或跨域全放都会被阻塞", () => {
    const report = evaluatePreflight({
      mode: "prod",
      env: {
        STARDUST_TOKEN: "local",
        MOS_NODE_CA: "pub-key",
        MOS_TLS: "1",
        MOS_AUTHZ: "1",
        MOS_LOGIN: "1",
        MOS_CORS_ORIGINS: "*",
      },
      recordOk: true,
      s3dfsOk: true,
      stardustOk: true,
      aliveWorkers: 3,
      memberCount: 3,
    });
    const blocked = report.items.filter((i) => i.level === "blocker").map((i) => i.id).sort();
    expect(blocked).toEqual(["cors", "gateway-token", "session-secret", "stardust-token-weak"]);
  });
});
