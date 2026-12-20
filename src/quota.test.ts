import { describe, expect, test } from "bun:test";
import { quotaExceeded } from "./quota.ts";

describe("配额", () => {
  test("并发到上限时说明超了哪一项", () => {
    const why = quotaExceeded({ concurrent: 4 }, { running: 4, cpuHours: 0, gpuHours: 0, storageMiB: 0 });
    expect(why).toMatch(/并发上限 4/);
    expect(quotaExceeded({ concurrent: 4 }, { running: 3, cpuHours: 0, gpuHours: 0, storageMiB: 0 })).toBeNull();
  });

  test("核时和存储超了也说明", () => {
    expect(quotaExceeded({ cpuHours: 1 }, { running: 0, cpuHours: 1.2, gpuHours: 0, storageMiB: 0 })).toMatch(/CPU/);
    expect(quotaExceeded({ storageMiB: 10 }, { running: 0, cpuHours: 0, gpuHours: 0, storageMiB: 11 })).toMatch(/存储/);
  });
});
