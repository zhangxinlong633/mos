import { describe, expect, test } from "bun:test";
import { orderByFairShare, resourceUnits, type FairShareJob } from "./fair-share.ts";

describe("多命名空间加权公平共享调度", () => {
  test("A 提交大量任务而 B 只提交少量任务时，B 不必等 A 全部跑完才开始", () => {
    const jobs: FairShareJob<string>[] = [
      ...Array.from({ length: 10 }, (_, i) => ({
        namespace: "team-a",
        resources: { cpu: 2, memoryMiB: 4096, gpu: 0 },
        payload: `a-${i}`,
      })),
      { namespace: "team-b", resources: { cpu: 2, memoryMiB: 4096, gpu: 0 }, payload: "b-0" },
      { namespace: "team-b", resources: { cpu: 2, memoryMiB: 4096, gpu: 0 }, payload: "b-1" },
    ];

    const ordered = orderByFairShare(jobs, { "team-a": 100, "team-b": 0 });
    expect(ordered[0].payload).toBe("b-0");
    expect(ordered[1].payload).toBe("b-1");
    expect(ordered.filter((j) => j.namespace === "team-a").map((j) => j.payload)).toEqual(
      Array.from({ length: 10 }, (_, i) => `a-${i}`),
    );
  });

  test("按资源用量（GPU/CPU/内存）而不是件数计，高配任务占更多份额", () => {
    const small: FairShareJob<string> = {
      namespace: "small",
      resources: { cpu: 1, memoryMiB: 1024, gpu: 0 },
      payload: "s",
    };
    const gpu: FairShareJob<string> = {
      namespace: "gpu",
      resources: { cpu: 4, memoryMiB: 8192, gpu: 2 },
      payload: "g",
    };
    expect(resourceUnits(gpu.resources)).toBeGreaterThan(resourceUnits(small.resources));

    const ordered = orderByFairShare([gpu, gpu, small, small, small], { small: 0, gpu: 0 });
    // 首件出队后，gpu 虚拟用量暴涨，后续小任务优先插队保持资源公平
    expect(ordered[0].namespace).toBe("gpu");
    expect(ordered[1].namespace).toBe("small");
    expect(ordered[2].namespace).toBe("small");
  });

  test("支持命名空间权重，权重翻倍获得双倍调度比例", () => {
    const jobs: FairShareJob<string>[] = [
      ...Array.from({ length: 6 }, (_, i) => ({ namespace: "vip", payload: `v-${i}` })),
      ...Array.from({ length: 6 }, (_, i) => ({ namespace: "std", payload: `s-${i}` })),
    ];
    const ordered = orderByFairShare(jobs, { vip: 10, std: 10 }, { vip: 2, std: 1 });
    const firstSix = ordered.slice(0, 6);
    const vipCount = firstSix.filter((j) => j.namespace === "vip").length;
    const stdCount = firstSix.filter((j) => j.namespace === "std").length;
    expect(vipCount).toBeGreaterThan(stdCount);
  });
});
