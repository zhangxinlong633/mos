import { describe, expect, test } from "bun:test";
import {
  appendMessage,
  buildSession,
  messageKey,
  sessionKey,
  sessionPrefix,
  sortSessions,
  type ChatMessage,
} from "./session.ts";

describe("键", () => {
  test("会话元数据键", () => {
    expect(sessionKey("work")).toBe("neo/session/work");
  });

  test("消息键带补零序号，扫出来就是时间序", () => {
    expect(messageKey("work", 0)).toBe("neo/session/work/msg/000000");
    expect(messageKey("work", 41)).toBe("neo/session/work/msg/000041");
    const a = messageKey("work", 9);
    const b = messageKey("work", 10);
    expect(a < b).toBe(true);
  });

  test("前缀扫用于列消息", () => {
    expect(sessionPrefix("work")).toBe("neo/session/work/msg/");
  });
});

describe("buildSession", () => {
  test("新会话带标题、模型与时间", () => {
    const s = buildSession({ id: "work", title: "改 place.ts", model: "deepseek-chat", now: 1000 });
    expect(s.id).toBe("work");
    expect(s.title).toBe("改 place.ts");
    expect(s.model).toBe("deepseek-chat");
    expect(s.createdAt).toBe(1000);
    expect(s.updatedAt).toBe(1000);
  });

  test("没标题时用默认名", () => {
    expect(buildSession({ id: "work", now: 1 }).title).toBe("新会话");
  });
});

describe("appendMessage", () => {
  test("追加消息推进 updatedAt 与条数", () => {
    const s = buildSession({ id: "work", now: 1000 });
    const msg: ChatMessage = { role: "user", text: "你好", at: 2000 };
    const next = appendMessage(s, msg);
    expect(next.messages).toBe(1);
    expect(next.updatedAt).toBe(2000);
  });

  test("首条用户消息可作标题", () => {
    const s = buildSession({ id: "work", now: 1000 });
    const next = appendMessage(s, { role: "user", text: "帮我看下任务", at: 2000 }, { titleFrom: true });
    expect(next.title).toBe("帮我看下任务");
  });

  test("标题过长会截断", () => {
    const s = buildSession({ id: "work", now: 1000 });
    const long = "一".repeat(80);
    const next = appendMessage(s, { role: "user", text: long, at: 2000 }, { titleFrom: true });
    expect(next.title.length).toBeLessThanOrEqual(24);
    expect(next.title.endsWith("…")).toBe(true);
  });

  test("已有自定义标题时不覆盖", () => {
    const s = { ...buildSession({ id: "work", now: 1000 }), title: "我自己起的" };
    const next = appendMessage(s, { role: "user", text: "新问题", at: 2000 }, { titleFrom: true });
    expect(next.title).toBe("我自己起的");
  });
});

describe("sortSessions", () => {
  test("最近更新的在前", () => {
    const a = { ...buildSession({ id: "a", now: 1 }), updatedAt: 100 };
    const b = { ...buildSession({ id: "b", now: 1 }), updatedAt: 300 };
    expect(sortSessions([a, b]).map((s) => s.id)).toEqual(["b", "a"]);
  });
});
