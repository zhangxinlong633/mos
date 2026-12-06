// 上线前联调：任务与存储一起用。需要已经 up 的本机节点。
import { spawnSync } from "node:child_process";
import { getFile, getRecord, getTask, openClient, s3dfsHealth } from "../src/client.ts";
import { s3dfsReadyMessage } from "../src/ready.ts";

const root = import.meta.dir + "/..";
const { env, namespace } = await openClient(root);

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

const health = await s3dfsHealth(env);
if (!health.ok) fail(s3dfsReadyMessage(false));

const submitted = spawnSync("bun", ["src/operate.ts"], {
  cwd: root,
  input: JSON.stringify({ op: "submit", program: "programs/echo.json" }),
  encoding: "utf8",
});
const out = `${submitted.stdout ?? ""}${submitted.stderr ?? ""}`;
if (submitted.status !== 0) fail(`提交失败：${out.trim()}`);

const jobId = out.match(/job_[a-z0-9_]+/)?.[0];
if (!jobId) fail(`没有任务编号：${out.trim()}`);

let status = "";
for (let i = 0; i < 40; i += 1) {
  const got = await getTask(env, jobId) as { job?: { status?: string } };
  status = got.job?.status ?? "";
  if (status === "succeeded" || status === "failed" || status === "rejected") break;
  await Bun.sleep(250);
}
if (status !== "succeeded") fail(`任务没有成功：${jobId} ${status}`);

const recordRaw = await getRecord(env, namespace, `task/${jobId}`);
if (!recordRaw) fail(`没有任务记录 task/${jobId}`);
const record = JSON.parse(recordRaw) as {
  id?: string;
  outputs?: { bucket?: string; log?: string; result?: string };
};
if (record.id !== jobId) fail("任务记录 id 对不上");
if (!record.outputs?.bucket || !record.outputs.log || !record.outputs.result) {
  fail(`任务记录缺少输出键：${recordRaw}`);
}

// stardust 写入的键已含 ns/<namespace>/…，读时不再加运维命名空间前缀。
const result = await getFile(env, "", record.outputs.bucket, record.outputs.result);
if (result === null) fail(`读不到结果对象 ${record.outputs.bucket}/${record.outputs.result}`);

console.log(`task-storage-run ok  ${jobId}  result=${JSON.stringify(result.trim())}`);
