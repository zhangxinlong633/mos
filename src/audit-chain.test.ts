import { describe, expect, test } from "bun:test";
import { chainAudit, findAuditBreak } from "./audit-chain.ts";
import type { AuditEntry } from "./audit.ts";

const row = (at: number, action: string): AuditEntry => ({
  actor: "alice", action, target: "task/1", ok: true, namespace: "mos", at, key: `audit/${at}`,
});

describe("审计链", () => {
  test("串起来以后能核对，改一条就报断点", () => {
    const chained = chainAudit([row(1, "task.submit"), row(2, "task.finish")]);
    expect(findAuditBreak(chained)).toBeNull();
    chained[1] = { ...chained[1]!, action: "task.cancel" };
    expect(findAuditBreak(chained)).toBe("audit/2");
  });
});
