import { describe, expect, test } from "bun:test";
import { applySecurityHeaders, corsOrigin, parsePortList, proxyTargetAllowed } from "./gateway-proxy.ts";

describe("网关本机页代理", () => {
  const env = { RECORD_PORT: "9820", S3DFS_API_PORT: "9000", STARDUST_API_PORT: "9740" };

  test("控制面端口一律拒绝，包括领证口和网关自己", () => {
    for (const port of ["9820", "9829", "9000", "9800", "9100", "9740", "9750", "9780"]) {
      const got = proxyTargetAllowed(port, env);
      expect(got.ok).toBe(false);
      if (!got.ok) expect(got.status).toBe(403);
    }
  });

  test("系统端口和非数字拒绝", () => {
    expect(proxyTargetAllowed("22", env).ok).toBe(false);
    expect(proxyTargetAllowed("80", env).ok).toBe(false);
    const bad = proxyTargetAllowed("59a0", env);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.status).toBe(400);
  });

  test("没配白名单时放行 GUI 常用端口", () => {
    expect(proxyTargetAllowed("5901", env)).toEqual({ ok: true, port: 5901 });
  });

  test("配了 MOS_PROXY_PORTS 只放行清单里的端口", () => {
    const strict = { ...env, MOS_PROXY_PORTS: "5900-5999,6080" };
    expect(proxyTargetAllowed("5950", strict).ok).toBe(true);
    expect(proxyTargetAllowed("6080", strict).ok).toBe(true);
    expect(proxyTargetAllowed("6081", strict).ok).toBe(false);
    // 白名单也盖不过控制面
    expect(proxyTargetAllowed("9740", { ...env, MOS_PROXY_PORTS: "9000-9999" }).ok).toBe(false);
  });

  test("端口清单写错时报错，不悄悄放宽", () => {
    expect(() => parsePortList("5900-")).toThrow();
    expect(() => parsePortList("6000-5000")).toThrow();
    expect(proxyTargetAllowed("5901", { MOS_PROXY_PORTS: "abc" }).ok).toBe(false);
  });
});

describe("网关跨域", () => {
  test("本机开发保持 *", () => {
    expect(corsOrigin("http://evil.example", {})).toBe("*");
  });

  test("加固后默认不发跨域头", () => {
    expect(corsOrigin("http://evil.example", { MOS_GATEWAY_TOKEN: "t" })).toBeNull();
    expect(corsOrigin("http://evil.example", { MOS_LOGIN: "1" })).toBeNull();
  });

  test("按清单回显来源", () => {
    const env = { MOS_LOGIN: "1", MOS_CORS_ORIGINS: "https://console.example, https://ops.example" };
    expect(corsOrigin("https://ops.example", env)).toBe("https://ops.example");
    expect(corsOrigin("https://evil.example", env)).toBeNull();
    expect(corsOrigin(null, env)).toBeNull();
  });

  test("安全响应头在 HTTPS 下自动附加 HSTS，明文下不误发", () => {
    const h1 = new Headers();
    applySecurityHeaders(h1, { secure: false });
    expect(h1.get("x-content-type-options")).toBe("nosniff");
    expect(h1.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(h1.get("referrer-policy")).toBe("no-referrer");
    expect(h1.get("strict-transport-security")).toBeNull();

    const h2 = new Headers();
    applySecurityHeaders(h2, { secure: true });
    expect(h2.get("strict-transport-security")).toContain("max-age=");
  });
});
