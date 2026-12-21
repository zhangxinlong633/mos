import { describe, expect, test } from "bun:test";
import { GrantDenied, outputWriteAllowed, parseRole, requireGrant, roleAllows, roleForOp, type GrantRecord } from "./grant.ts";

describe("授权角色", () => {
  test("三种角色，高的包含低的", () => {
    expect(parseRole("只读")).toBe("read");
    expect(roleAllows("read", "read")).toBe(true);
    expect(roleAllows("read", "submit")).toBe(false);
    expect(roleAllows("submit", "read")).toBe(true);
    expect(roleAllows("ops", "submit")).toBe(true);
    expect(roleAllows(undefined, "read")).toBe(false);
  });

  test("操作对应最低角色", () => {
    expect(roleForOp("list")).toBe("read");
    expect(roleForOp("wait")).toBe("read");
    expect(roleForOp("result")).toBe("read");
    expect(roleForOp("log")).toBe("read");
    expect(roleForOp("submit")).toBe("submit");
    expect(roleForOp("file")).toBe("submit");
    expect(roleForOp("verify")).toBe("ops");
  });

  test("没开授权时不查记录", async () => {
    const env = {} as Record<string, string>;
    expect(await requireGrant(env, { subject: "reader", namespace: "mos", need: "ops" })).toBeNull();
  });

  test("工人只能写声明的输出键", () => {
    const files = [{ bucket: "files", key: "out.txt" }];
    expect(outputWriteAllowed(files, "files", "out.txt")).toBe(true);
    expect(outputWriteAllowed(files, "files", "other.txt")).toBe(false);
  });
});

describe("授权拒绝", () => {
  test("只读主体不能提交", async () => {
    const record: GrantRecord = { subject: "reader", roles: { mos: "read" } };
    const env = {
      MOS_AUTHZ: "1",
      RECORD_URL: "http://grant.test",
    };
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL) => {
      const href = String(url);
      if (decodeURIComponent(href).includes("grant/reader")) return new Response(JSON.stringify(record));
      return new Response("missing", { status: 404 });
    }) as typeof fetch;
    try {
      await expect(requireGrant(env, { subject: "reader", namespace: "mos", need: "submit" })).rejects.toBeInstanceOf(GrantDenied);
      expect(await requireGrant(env, { subject: "reader", namespace: "mos", need: "read" })).toBe("read");
      await expect(requireGrant(env, { subject: "reader", namespace: "other", need: "read" })).rejects.toThrow(/other/);
    } finally {
      globalThis.fetch = original;
    }
  });
});
