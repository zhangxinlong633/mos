import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { getFile, getRecord, listTasks, openClient, putFile, putRecord, submitTask } from "../src/client.ts";

const root = import.meta.dir + "/..";
const { env, namespace } = await openClient(root);
const lines: string[] = [];

function check(name: string, ok: boolean, detail = ""): void {
  lines.push(`${ok ? "通过" : "未过"}  ${name}${detail ? "  " + detail : ""}`);
}

const stamp = Date.now().toString(36);
await putRecord(env, namespace, `iso/${stamp}`, "mos-value");
await putRecord(env, "other", `iso/${stamp}`, "other-value");
const mosRecord = await getRecord(env, namespace, `iso/${stamp}`);
const otherRecord = await getRecord(env, "other", `iso/${stamp}`);
check("记录命名空间互不可见", mosRecord === "mos-value" && otherRecord === "other-value" && mosRecord !== otherRecord);

await putFile(env, namespace, "files", `iso-${stamp}.txt`, "mos-file");
await putFile(env, "other", "files", `iso-${stamp}.txt`, "other-file");
const mosFile = await getFile(env, namespace, "files", `iso-${stamp}.txt`);
const otherFile = await getFile(env, "other", "files", `iso-${stamp}.txt`);
check("文件命名空间互不可见", mosFile === "mos-file" && otherFile === "other-file");

const mosTask = await submitTask(env, namespace, { idempotencyKey: `mos-${stamp}`, shell: "echo mos-task" }) as { job?: { id?: string; namespace?: string } };
const otherTask = await submitTask(env, "other", { idempotencyKey: `other-${stamp}`, shell: "echo other-task" }) as { job?: { id?: string } };
const listed = await listTasks(env, namespace) as { jobs?: { id?: string }[] };
const ids = new Set((listed.jobs ?? []).map((job) => job.id));
check("任务命名空间互不可见", Boolean(mosTask.job?.id && ids.has(mosTask.job.id) && otherTask.job?.id && !ids.has(otherTask.job.id)), `mos=${mosTask.job?.namespace ?? ""}`);

function runOperate(payload: string, extra?: Record<string, string>): string {
  const child = spawnSync("bun", ["src/operate.ts"], {
    cwd: root,
    input: payload,
    encoding: "utf8",
    env: { ...process.env, ...extra },
  });
  return `${child.stdout ?? ""}${child.stderr ?? ""}`;
}

const refused = runOperate('{"op":"submit","program":"programs/linux-only.json"}');
check("系统对不上就说明", refused.includes("linux/amd64") && refused.includes("darwin/arm64") && !refused.includes("改派"));

const recordFile = runOperate('{"op":"file","path":"var/record"}');
check("记录库日志不进入文件业务", recordFile.includes("留在本机"));

const health = await (await fetch(`http://127.0.0.1:${env.S3DFS_API_PORT}/_s3dfs/health`)).json() as { ok?: boolean };
check("文件业务健康检查通过", health.ok === true);

const view = spawnSync("bun", ["scripts/cluster-status.ts"], { cwd: root, encoding: "utf8" });
const shown = `${view.stdout ?? ""}`.replace(/\u001b\[[0-9;]*m/g, "");
check("查看时文件业务为正常且不出现仓库名", shown.includes("分布式FS") && shown.includes("正常") && !/dleveldb|stardust|neoagent/.test(shown));
check("查看时写明命名空间 mos", shown.includes("mos"));

check("单机副本数为 1", (env.MOS_PEERS ?? "") === "");

await writeFile(`/tmp/mos-todo-${stamp}.txt`, "handoff");
const handedAfter = runOperate(`{"op":"file","path":"/tmp/mos-todo-${stamp}.txt"}`);
const readBack = await getFile(env, namespace, "files", `mos-todo-${stamp}.txt`);
check("整份文件写入 mos 再读出", handedAfter.includes("文件已交接") && readBack === "handoff", handedAfter.trim());

const submitted = runOperate('{"op":"submit","program":"programs/echo.json"}');
const jobId = submitted.match(/job_[a-z0-9_]+/)?.[0] ?? "";
let done = false;
let record = "";
for (let i = 0; i < 20 && jobId; i += 1) {
  const got = await (await fetch(`http://127.0.0.1:${env.STARDUST_API_PORT}/v1/jobs/${jobId}`, {
    headers: { authorization: `Bearer ${env.STARDUST_TOKEN}` },
  })).json() as { job?: { status?: string } };
  if (got.job?.status === "succeeded" || got.job?.status === "failed") {
    done = got.job.status === "succeeded";
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
}
record = (await getRecord(env, namespace, `task/${jobId}`)) ?? "";
check("对得上的命令跑完且 mos 里有任务记录", done && record.includes(jobId), jobId);
check(
  "任务记录带输出对象键",
  record.includes('"outputs"') && record.includes("stardust") && record.includes(`/jobs/${jobId}/result`),
  record.slice(0, 160),
);

const assigned = runOperate('{"op":"submit","program":"programs/linux-only.json"}', { MOS_NODES: "peer=linux/amd64" });
check("第二台登记后由对得上的机器领取", assigned.includes("交给 peer") && assigned.includes("不会在这里跑"));

const inKey = `todo-in-${stamp}.txt`;
const outKey = `todo-out-${stamp}.txt`;
const idem = `todo-copy-${stamp}`;
await putFile(env, namespace, "files", inKey, "todo-cargo");
const copyOnce = runOperate(JSON.stringify({
  op: "submit",
  program: "programs/copy-file.json",
  idempotencyKey: idem,
  inputs: [{ bucket: "files", key: inKey }],
  files: [{ bucket: "files", key: outKey }],
}));
const copyId = copyOnce.match(/job_[a-z0-9_]+/)?.[0] ?? "";
const copyFile = await getFile(env, namespace, "files", outKey);
check("任务读输入并交出业务文件", Boolean(copyId) && copyFile === "todo-cargo", copyOnce.slice(0, 120));
const copyAgain = runOperate(JSON.stringify({
  op: "submit",
  program: "programs/copy-file.json",
  idempotencyKey: idem,
  inputs: [{ bucket: "files", key: inKey }],
  files: [{ bucket: "files", key: outKey }],
}));
const copyId2 = copyAgain.match(/job_[a-z0-9_]+/)?.[0] ?? "";
check("同幂等键只保留一件工作", copyId === copyId2 && /"created"\s*:\s*false/.test(copyAgain), copyAgain.slice(0, 120));

console.log(lines.join("\n"));
if (lines.some((line) => line.startsWith("未过"))) process.exit(1);
