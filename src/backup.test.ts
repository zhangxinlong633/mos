import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBackup, listBackups, pruneBackups, restoreBackup, verifyBackup, type BackupIO } from "./backup.ts";
import { buildTaskRecord, jobOutputKeys } from "./task-record.ts";

function memoryIO() {
  const records = new Map<string, string>();
  const objects = new Map<string, Uint8Array>();
  const rKey = (ns: string, key: string) => `${ns}\0${key}`;
  const oKey = (ns: string, bucket: string, key: string) => `${ns}\0${bucket}\0${key}`;
  const io: BackupIO = {
    async scanKeys(ns, prefix) {
      const out: string[] = [];
      for (const full of records.keys()) {
        const [rNs, key] = full.split("\0");
        if (rNs === ns && key.startsWith(prefix)) out.push(key);
      }
      return out.sort();
    },
    async getRecord(ns, key) {
      return records.get(rKey(ns, key)) ?? null;
    },
    async putRecord(ns, key, value) {
      records.set(rKey(ns, key), value);
    },
    async getObject(ns, bucket, key) {
      return objects.get(oKey(ns, bucket, key)) ?? null;
    },
    async putObject(ns, bucket, key, body) {
      objects.set(oKey(ns, bucket, key), new Uint8Array(body));
    },
  };
  return { io, records, objects };
}

describe("完整备份与带校验恢复", () => {
  test("全量导出系统记录、业务记录与对象正文，并完整还原到空集群", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "mos-backup-test-"));
    try {
      const src = memoryIO();
      await src.io.putRecord("mos-system", "member/n1", JSON.stringify({ id: "n1" }));
      await src.io.putRecord("mos-system", "secret/api", JSON.stringify({ cipher: "enc" }));
      await src.io.putRecord("mos-system", "quota/mos", JSON.stringify({ maxConcurrent: 10 }));
      const task = buildTaskRecord({
        id: "j1",
        program: "copy",
        namespace: "mos",
        inputs: [{ bucket: "files", key: "in/a.txt" }],
        files: [{ bucket: "files", key: "out/b.txt" }],
        outputs: jobOutputKeys("mos", "j1"),
      });
      await src.io.putRecord("mos", "task/j1", JSON.stringify(task));
      await src.io.putObject("mos", "files", "in/a.txt", new TextEncoder().encode("hello-in"));
      await src.io.putObject("mos", "files", "out/b.txt", new TextEncoder().encode("hello-out"));
      await src.io.putObject("", "stardust", task.outputs.result, new TextEncoder().encode("ok"));

      const manifest = await createBackup(dir, src.io, { systemNamespace: "mos-system", namespace: "mos" });
      expect(manifest.objects).toHaveLength(3);

      const verified = await verifyBackup(dir);
      expect(verified.ok).toBe(true);
      expect(verified.objectsCount).toBe(3);
      expect(verified.recordsCount).toBeGreaterThanOrEqual(4);
      expect(verified.verifiedFiles).toBe(manifest.records.length + 3);

      const listed = await listBackups(path.dirname(dir));
      expect(listed.some((item) => item.name === path.basename(dir) && item.objectsCount === 3)).toBe(true);

      const dst = memoryIO();
      const restored = await restoreBackup(dir, dst.io);
      expect(restored.objectsRestored).toBe(3);
      expect(await dst.io.getRecord("mos-system", "secret/api")).toBe(JSON.stringify({ cipher: "enc" }));
      expect(await dst.io.getRecord("mos", "task/j1")).toBe(JSON.stringify(task));
      expect(new TextDecoder().decode((await dst.io.getObject("mos", "files", "out/b.txt"))!)).toBe("hello-out");
      expect(new TextDecoder().decode((await dst.io.getObject("", "stardust", task.outputs.result))!)).toBe("ok");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("备份对象被篡改或损坏时拒绝恢复，不向目标集群写脏数据", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "mos-backup-corrupt-"));
    try {
      const src = memoryIO();
      const task = buildTaskRecord({
        id: "j1",
        program: "echo",
        namespace: "mos",
        outputs: jobOutputKeys("mos", "j1"),
      });
      await src.io.putRecord("mos", "task/j1", JSON.stringify(task));
      await src.io.putObject("", "stardust", task.outputs.result, new TextEncoder().encode("clean"));

      const manifest = await createBackup(dir, src.io, { systemNamespace: "mos-system", namespace: "mos" });
      await writeFile(path.join(dir, manifest.objects[0].file), "tampered");

      const dst = memoryIO();
      await expect(restoreBackup(dir, dst.io)).rejects.toThrow(/校验失败/);
      expect(dst.records.size).toBe(0);
      expect(dst.objects.size).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("按份数清理过期自动备份，保留最新 N 份和手工基线目录", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "mos-backup-prune-"));
    try {
      const dirs = [
        "2026-12-20T03-30-00-000Z",
        "2026-12-21T03-30-00-000Z",
        "2026-12-22T03-30-00-000Z",
        "2026-12-23T03-30-00-000Z",
        "prelaunch-baseline",
      ];
      for (const name of dirs) await mkdir(path.join(dir, name), { recursive: true });

      const result = await pruneBackups(dir, 2);
      expect(result.kept).toEqual(["2026-12-23T03-30-00-000Z", "2026-12-22T03-30-00-000Z"]);
      expect(result.removed).toEqual(["2026-12-21T03-30-00-000Z", "2026-12-20T03-30-00-000Z"]);
      const remaining = (await readdir(dir)).sort();
      expect(remaining).toEqual([
        "2026-12-22T03-30-00-000Z",
        "2026-12-23T03-30-00-000Z",
        "prelaunch-baseline",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
