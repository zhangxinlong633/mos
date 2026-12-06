// Neo Agent 运营入口：提交、查看、列出、取消任务。任务在 stardust，并带上 Mos 的命名空间。
import path from "node:path";
import { readFile } from "node:fs/promises";
import { cancelTask, getTask, listTasks, openClient, putFile, putRecord, s3dfsHealth, submitTask } from "./client.ts";
import { explain, hostOs, select, type Node, type Program } from "./place.ts";
import { s3dfsReadyMessage } from "./ready.ts";
import { buildTaskRecord, jobOutputKeys, type FileRef } from "./task-record.ts";

const root = import.meta.dir + "/..";
const { env, namespace } = await openClient(root);

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of Bun.stdin.stream()) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

type Request = {
  op?: string;
  program?: string;
  id?: string;
  path?: string;
  inputs?: FileRef[];
};

const raw = ((await readStdin()).trim() || process.env.NEO_TOOL_ARGS || "").trim();
const req = (raw ? JSON.parse(raw) : {}) as Request;

function knownNodes(): Node[] {
  const local: Node = { id: "local", os: hostOs(), arch: process.arch, wasm: env.WASM === "1" };
  const extra = (env.MOS_NODES ?? "").split(",").map((item) => item.trim()).filter(Boolean).map((item) => {
    const eq = item.indexOf("=");
    const id = eq < 0 ? item : item.slice(0, eq);
    const spec = eq < 0 ? "" : item.slice(eq + 1);
    const [os, arch] = spec.split("/");
    return { id, os: os || "linux", arch: arch || "any", wasm: false };
  });
  return [local, ...extra];
}

async function requireStorage(): Promise<void> {
  const health = await s3dfsHealth(env);
  if (!health.ok) throw new Error(s3dfsReadyMessage(false));
}

const op = req.op ?? "list";

try {
  if (op === "list") {
    console.log(JSON.stringify(await listTasks(env, namespace), null, 2));
  } else if (op === "get") {
    if (!req.id) throw new Error("get 需要 id。");
    console.log(JSON.stringify(await getTask(env, req.id), null, 2));
  } else if (op === "delete") {
    if (!req.id) throw new Error("delete 需要 id。");
    console.log(JSON.stringify(await cancelTask(env, req.id), null, 2));
  } else if (op === "submit") {
    await requireStorage();
    if (!req.program) throw new Error("submit 需要 program，指向一份程序清单。");
    const program = (await Bun.file(path.resolve(root, req.program)).json()) as Program;
    if (!program.command?.length) throw new Error("这份清单没有 command，当前入口只把命令交给分布式任务处理。");
    const nodes = knownNodes();
    const refused = explain(program, nodes);
    if (refused) throw new Error(refused);
    const chosen = select(program, nodes);
    const inputs = Array.isArray(req.inputs) ? req.inputs : [];
    if (chosen && chosen.id !== "local") {
      const placeholderId = `waiting-${program.name}`;
      await putRecord(env, namespace, `task/${placeholderId}`, JSON.stringify(buildTaskRecord({
        id: placeholderId,
        program: program.name,
        namespace,
        node: chosen.id,
        waiting: true,
        inputs,
        outputs: jobOutputKeys(namespace, placeholderId),
      })));
      console.log(`${program.name} 交给 ${chosen.id}（${chosen.os}/${chosen.arch}）领取。本机不对齐，不会在这里跑。`);
    } else {
      const submitted = await submitTask(env, namespace, {
        idempotencyKey: `${program.name}-${Date.now().toString(36)}`,
        command: program.command,
      }) as { job?: { id?: string; logKey?: string; resultKey?: string } };
      const jobId = submitted.job?.id ?? program.name;
      const outputs = {
        bucket: "stardust",
        log: submitted.job?.logKey ?? jobOutputKeys(namespace, jobId).log,
        result: submitted.job?.resultKey ?? jobOutputKeys(namespace, jobId).result,
      };
      await putRecord(env, namespace, `node/local`, JSON.stringify({
        id: "local",
        os: hostOs(),
        arch: process.arch,
      }));
      await putRecord(env, namespace, `task/${jobId}`, JSON.stringify(buildTaskRecord({
        id: jobId,
        program: program.name,
        namespace,
        node: "local",
        inputs,
        outputs,
      })));
      console.log(JSON.stringify(submitted, null, 2));
    }
  } else if (op === "file") {
    await requireStorage();
    if (!req.path) throw new Error("file 需要 path，指向已经写完的整份文件。");
    const abs = path.resolve(root, req.path);
    const recordDir = path.resolve(root, env.RECORD_DIR || "var/record");
    if (abs === recordDir || abs.startsWith(recordDir + path.sep)) {
      throw new Error("记录库的日志留在本机目录，不进入文件交接。");
    }
    const body = await readFile(abs);
    const key = path.basename(abs);
    await putFile(env, namespace, "files", key, body);
    console.log(`文件已交接。${key} 已进入分布式 S3DFS 的 ${namespace}。`);
  } else {
    throw new Error("op 只能是 submit、get、list、delete、file。");
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(2);
}
