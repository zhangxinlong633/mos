import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { selectExpiredTasks, writeChecksummedArchive, type TaskRowEntry } from "./retention.ts";
import { buildTaskRecord, jobOutputKeys } from "./task-record.ts";

function makeEntry(id: string, state: "succeeded" | "failed" | "running" | "queued", ts: number): TaskRowEntry {
  const rec = {
    ...buildTaskRecord({ id, program: "echo", namespace: "mos", outputs: jobOutputKeys("mos", id) }),
    state,
    verified: state === "succeeded",
    updatedAt: new Date(ts).toISOString(),
  };
  return { key: `task/${id}`, raw: JSON.stringify(rec), record: rec, timestampMs: ts };
}

describe("历史任务归档筛选与校验落盘", () => {
  test("绝不归档运行中/排队任务，始终保留最新 keepMin 条，仅归档过期终态任务", () => {
    const day = 86_400_000;
    const now = Date.UTC(2026, 11, 31);
    const cutoff = now - 30 * day;

    const entries = [
      makeEntry("new-ok", "succeeded", now - 2 * day),
      makeEntry("recent-ok", "succeeded", now - 40 * day), // 在 keepMin=2 内，保留
      makeEntry("old-running", "running", now - 60 * day), // 非终态，绝不删
      makeEntry("old-ok", "succeeded", now - 45 * day),
      makeEntry("old-fail", "failed", now - 50 * day),
    ];

    const expired = selectExpiredTasks(entries, { cutoffMs: cutoff, keepMin: 2 });
    expect(expired.map((e) => e.key).sort()).toEqual(["task/old-fail", "task/old-ok"]);
  });

  test("归档落盘同时写出 .sha256 校验文件", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "mos-ret-"));
    try {
      const res = await writeChecksummedArchive(dir, "tasks.json", [{ id: "j1" }]);
      expect(res.sha256).toHaveLength(64);
      const sumText = await readFile(`${res.filePath}.sha256`, "utf8");
      expect(sumText).toContain(`${res.sha256}  tasks.json`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
