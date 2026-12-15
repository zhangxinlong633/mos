import { describe, expect, test } from "bun:test";
import { extractTaskIds, renderSegments } from "./cards.ts";

describe("extractTaskIds", () => {
  test("识别 stardust 任务编号", () => {
    const ids = extractTaskIds("已完成 job_mxompsd3_960bd918，另见 job_abc12345_0123abcd。");
    expect(ids).toEqual(["job_mxompsd3_960bd918", "job_abc12345_0123abcd"]);
  });

  test("识别 GUI 任务编号", () => {
    expect(extractTaskIds("界面任务 gui_mxblifdz 已跑完")).toEqual(["gui_mxblifdz"]);
  });

  test("重复编号只留一次", () => {
    expect(extractTaskIds("job_a_1 job_a_1")).toEqual(["job_a_1"]);
  });

  test("没有编号返回空", () => {
    expect(extractTaskIds("一切正常")).toEqual([]);
    expect(extractTaskIds("")).toEqual([]);
  });

  test("不误抓普通单词", () => {
    expect(extractTaskIds("jobs 和 job 都不是编号")).toEqual([]);
  });
});

describe("renderSegments", () => {
  test("把正文切成文本与卡片片段", () => {
    const segs = renderSegments("已提交 job_a_1，稍后看结果。");
    expect(segs).toEqual([
      { kind: "text", text: "已提交 " },
      { kind: "card", id: "job_a_1" },
      { kind: "text", text: "，稍后看结果。" },
    ]);
  });

  test("只有编号时只出卡片", () => {
    expect(renderSegments("job_a_1")).toEqual([{ kind: "card", id: "job_a_1" }]);
  });

  test("没有编号时整段是文本", () => {
    expect(renderSegments("没有问题")).toEqual([{ kind: "text", text: "没有问题" }]);
  });

  test("空文本不产生片段", () => {
    expect(renderSegments("")).toEqual([]);
  });

  test("相邻编号各出一张卡片", () => {
    const segs = renderSegments("job_a_1 job_b_2");
    expect(segs.filter((s) => s.kind === "card")).toHaveLength(2);
  });
});
