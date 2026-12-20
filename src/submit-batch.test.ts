import { expect, test } from "bun:test";
import { batchSnapshot } from "./submit-batch.ts";

test("工人清单合并并发读取；刷新失败时不回退也不让同批请求重复冲击后端", async () => {
  let time = 0;
  let calls = 0;
  let unavailable = false;
  const read = batchSnapshot(async () => {
    calls++;
    if (unavailable) throw new Error("unavailable");
    return calls;
  }, 50, () => time);
  expect(await Promise.all([read(), read()])).toEqual([1, 1]);
  time = 50;
  unavailable = true;
  await expect(read()).rejects.toThrow("unavailable");
  await expect(read()).rejects.toThrow("unavailable");
  expect(calls).toBe(2);
  time = 100;
  unavailable = false;
  expect(await read()).toBe(3);
});
