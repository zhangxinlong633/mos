// neo 用来运营这套系统的入口：提交、查看、列出、删除任务。
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { forkProgram } from "./fork.ts";
import { hostOs, type Node, type Program } from "./place.ts";

type Job = {
  id: string;
  name: string;
  os: string;
  arch: string;
  runtime: string;
  status: "succeeded" | "failed" | "rejected";
  exitCode: number | null;
  node: string | null;
  log: string;
  createdAt: string;
};

const root = import.meta.dir + "/..";
const storePath = path.join(root, "var", "jobs.json");

function nodes(): Node[] {
  return [{
    id: "local",
    os: hostOs(),
    arch: process.arch,
    wasm: process.env.DOS_WASM === "1",
  }];
}

async function load(): Promise<Job[]> {
  try {
    return JSON.parse(await readFile(storePath, "utf8")) as Job[];
  } catch {
    return [];
  }
}

async function save(jobs: Job[]): Promise<void> {
  await mkdir(path.dirname(storePath), { recursive: true });
  await writeFile(storePath, JSON.stringify(jobs, null, 2));
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of Bun.stdin.stream()) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

type Request = { op?: string; program?: string; id?: string };

const raw = (await readStdin()).trim();
const req = (raw ? JSON.parse(raw) : {}) as Request;
const op = req.op ?? "list";
const jobs = await load();

if (op === "list") {
  console.log(JSON.stringify(jobs.map(({ log: _log, ...job }) => job), null, 2));
} else if (op === "get") {
  const job = jobs.find((item) => item.id === req.id);
  if (!job) {
    console.error(`没有任务 ${req.id ?? ""}。`);
    process.exit(2);
  }
  console.log(JSON.stringify(job, null, 2));
} else if (op === "delete") {
  const next = jobs.filter((item) => item.id !== req.id);
  if (next.length === jobs.length) {
    console.error(`没有任务 ${req.id ?? ""}。`);
    process.exit(2);
  }
  await save(next);
  console.log(`已删除 ${req.id}。`);
} else if (op === "submit") {
  if (!req.program) {
    console.error("submit 需要 program，指向一份程序清单。");
    process.exit(2);
  }
  const program = (await Bun.file(path.resolve(root, req.program)).json()) as Program;
  const createdAt = new Date().toISOString();
  try {
    const outcome = await forkProgram(program, nodes(), root);
    const job: Job = {
      id: program.name,
      name: program.name,
      os: program.os ?? "linux",
      arch: program.arch ?? "any",
      runtime: program.runtime === "wasm" ? "wasm" : "fork",
      status: outcome.exitCode === 0 ? "succeeded" : "failed",
      exitCode: outcome.exitCode,
      node: outcome.node.id,
      log: outcome.log,
      createdAt,
    };
    await save([job, ...jobs.filter((item) => item.id !== job.id)]);
    console.log(JSON.stringify({ ...job, log: job.log.trim() }, null, 2));
    if (outcome.exitCode !== 0) process.exit(outcome.exitCode);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const job: Job = {
      id: program.name,
      name: program.name,
      os: program.os ?? "linux",
      arch: program.arch ?? "any",
      runtime: program.runtime === "wasm" ? "wasm" : "fork",
      status: "rejected",
      exitCode: null,
      node: null,
      log: message,
      createdAt,
    };
    await save([job, ...jobs.filter((item) => item.id !== job.id)]);
    console.error(message);
    process.exit(2);
  }
} else {
  console.error("op 只能是 submit、get、list、delete。");
  process.exit(2);
}
