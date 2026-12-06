// 上线前联调：任务与存储一起用（含 P1 读写业务文件与幂等）。需要已经 up 的本机节点。
import { spawnSync } from "node:child_process";
import { getFile, getRecord, getTask, openClient, putFile, s3dfsHealth } from "../src/client.ts";
import { s3dfsReadyMessage } from "../src/ready.ts";

const root = import.meta.dir + "/..";
const { env, namespace } = await openClient(root);

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

function operate(payload: unknown): string {
  const child = spawnSync("bun", ["src/operate.ts"], {
    cwd: root,
    input: JSON.stringify(payload),
    encoding: "utf8",
  });
  const out = `${child.stdout ?? ""}${child.stderr ?? ""}`;
  if (child.status !== 0) fail(`operate 失败：${out.trim()}`);
  return out;
}

const health = await s3dfsHealth(env);
if (!health.ok) fail(s3dfsReadyMessage(false));

const stamp = Date.now().toString(36);
const inKey = `p1-in-${stamp}.txt`;
const outKey = `p1-out-${stamp}.txt`;
const idem = `p1-copy-${stamp}`;
await putFile(env, namespace, "files", inKey, "cargo-in");

const first = operate({
  op: "submit",
  program: "programs/copy-file.json",
  idempotencyKey: idem,
  inputs: [{ bucket: "files", key: inKey }],
  files: [{ bucket: "files", key: outKey }],
});
const jobId = first.match(/job_[a-z0-9_]+/)?.[0];
if (!jobId) fail(`没有任务编号：${first.trim()}`);
if (!first.includes('"created": true') && !first.includes('"created":true')) {
  // stardust 首次应为 created true；容忍空白格式
  if (!/"created"\s*:\s*true/.test(first)) fail(`首次提交应创建新任务：${first.trim()}`);
}

const cargo = await getFile(env, namespace, "files", outKey);
if (cargo !== "cargo-in") fail(`业务输出不对：${JSON.stringify(cargo)}`);

const recordRaw = await getRecord(env, namespace, `task/${jobId}`);
if (!recordRaw?.includes(outKey) || !recordRaw.includes(inKey)) {
  fail(`任务记录缺少业务文件键：${recordRaw}`);
}

const second = operate({
  op: "submit",
  program: "programs/copy-file.json",
  idempotencyKey: idem,
  inputs: [{ bucket: "files", key: inKey }],
  files: [{ bucket: "files", key: outKey }],
});
const jobId2 = second.match(/job_[a-z0-9_]+/)?.[0];
if (jobId2 !== jobId) fail(`幂等未命中：${jobId} vs ${jobId2}`);
if (!/"created"\s*:\s*false/.test(second)) fail(`重复提交应 created=false：${second.trim()}`);

const echo = operate({ op: "submit", program: "programs/echo.json", idempotencyKey: `echo-${stamp}`, wait: true });
const echoId = echo.match(/job_[a-z0-9_]+/)?.[0];
if (!echoId) fail(`echo 没有任务编号：${echo.trim()}`);
const echoJob = await getTask(env, echoId) as { job?: { status?: string; resultKey?: string } };
if (echoJob.job?.status !== "succeeded") fail(`echo 未成功：${echoId}`);
const echoRecord = await getRecord(env, namespace, `task/${echoId}`);
if (!echoRecord?.includes("stardust")) fail(`echo 记录缺少输出：${echoRecord}`);
const resultKey = JSON.parse(echoRecord).outputs.result as string;
const result = await getFile(env, "", "stardust", resultKey);
if (result === null) fail(`读不到 echo 结果 ${resultKey}`);

console.log(`task-storage-run ok  copy=${jobId}  echo=${echoId}  cargo=${JSON.stringify(cargo)}`);
