import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createTaskWorkdir } from "./task-workdir.ts";

describe("每任务独立临时目录与磁盘配额", () => {
  test("按任务创建隔离目录、统计字节并校验配额，结束后清理", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mos-workdir-root-"));
    try {
      const wd = await createTaskWorkdir(root, "job/123", 1); // 1 MiB quota
      expect(existsSync(wd.dir)).toBe(true);

      await writeFile(path.join(wd.dir, "a.bin"), new Uint8Array(1024));
      const okCheck = await wd.checkQuota();
      expect(okCheck.ok).toBe(true);
      expect(okCheck.usedBytes).toBe(1024);

      await writeFile(path.join(wd.dir, "big.bin"), new Uint8Array(1024 * 1024 + 10));
      const overCheck = await wd.checkQuota();
      expect(overCheck.ok).toBe(false);
      expect(overCheck.usedBytes).toBeGreaterThan(overCheck.quotaBytes);

      await wd.cleanup();
      expect(existsSync(wd.dir)).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
