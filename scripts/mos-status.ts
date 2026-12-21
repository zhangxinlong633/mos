// 统一值班：四分部在岗 + 命名空间里任务运行时状态 + 账货是否可读。
import { getFile, getRecord, listTasks, openClient, s3dfsHealth, serviceOrigin } from "../src/client.ts";
import { cargoLine, summarizeJob, taskStateLine } from "../src/status-view.ts";
import { isVerified } from "../src/task-record.ts";
import type { MosTaskState } from "../src/task-state.ts";
import { mosFetch, mosScheme } from "../src/tls-fetch.ts";

const root = import.meta.dir + "/..";
const { env, namespace } = await openClient(root);

const color = process.env.NO_COLOR
  ? { reset: "", bold: "", dim: "", green: "", red: "", cyan: "" }
  : { reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m", green: "\x1b[32m", red: "\x1b[31m", cyan: "\x1b[36m" };

async function probe(url: string, headers?: Record<string, string>): Promise<{ reach: boolean; ok: boolean }> {
  try {
    const res = await mosFetch(env, url, { headers, signal: AbortSignal.timeout(2000) });
    return { reach: true, ok: res.ok };
  } catch {
    return { reach: false, ok: false };
  }
}

function paint(ok: boolean, good: string, bad: string): string {
  return ok ? `${color.green}${good}${color.reset}` : `${color.red}${bad}${color.reset}`;
}

const token = env.STARDUST_TOKEN ?? "";
const authHeaders = token ? { authorization: `Bearer ${token}` } : undefined;
const record = await probe(`${serviceOrigin(env, "record")}/_dleveldb/chord/ping`);
const disk = await s3dfsHealth(env);
const diskBody = (disk.body && typeof disk.body === "object") ? disk.body as { replicaShort?: number; liveBlocks?: number; dataReplicas?: number } : {};
const task = await probe(`${serviceOrigin(env, "stardust")}/health`, authHeaders);
// 队列口可能要令牌，能连上即视为工人进程在。
const queueHost = env.STARDUST_QUEUE_HOST?.trim() || "127.0.0.1";
const queue = await probe(`${mosScheme(env)}://${queueHost}:${env.STARDUST_QUEUE_PORT ?? "9750"}/`);
const recordOk = record.ok;
const taskOk = task.ok;
const queueOk = queue.reach;

type Overview = {
  workers?: { alive?: number };
  counts?: Record<string, number>;
  queue?: { ready?: number; delayed?: number };
};
let overview: Overview = {};
if (taskOk) {
  try {
    const res = await mosFetch(env, `${serviceOrigin(env, "stardust")}/v1/overview`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) overview = await res.json() as Overview;
  } catch {
    overview = {};
  }
}

const alive = Number(overview.workers?.alive ?? 0);
const counts = overview.counts ?? {};
const queued = Number(counts.queued ?? 0);
const running = Number(counts.running ?? 0);
const taskReady = taskOk && queueOk;

const planes = [
  { ok: recordOk, title: "分布式KVDB" },
  { ok: disk.ok, title: "分布式FS" },
  { ok: taskReady, title: "分布式任务" },
  { ok: true, title: "Neo Agent" },
];
const ready = planes.filter((p) => p.ok).length;
const lead = ready === planes.length
  ? `${color.bold}值班正常。${color.reset} 命名空间 ${namespace} 可承接提交；文件业务${disk.ok ? "就绪" : "未就绪"}。`
  : `${color.bold}值班不完整。${color.reset} ${planes.length - ready} 项未就绪，缺的不要当已上线。命名空间 ${namespace}。`;

const lines: string[] = [
  lead,
  "",
  `${color.dim}四分部${color.reset}`,
  ...planes.map((p) => `  ${p.title}  ${paint(p.ok, "正常", "未就绪")}`),
  `  传输  ${mosScheme(env) === "https" ? "加密（双向 TLS）" : "明文"}`,
  diskBody.replicaShort
    ? `  副本不足 ${diskBody.replicaShort}`
    : `  副本  ${disk.ok ? "按健康检查未报不足" : "文件业务未就绪，先看存储"}`,
  "",
  `${color.dim}任务运行时${color.reset}`,
  taskReady
    ? `  工人在岗 ${alive}  等候 ${queued}  运行中 ${running}`
    : `  分布式任务未就绪，暂无运行时统计`,
];

type JobRow = {
  id?: string;
  status?: string;
  state?: MosTaskState;
  verified?: boolean;
  namespace?: string | null;
  program?: string | { name?: string } | null;
  shell?: string | null;
  command?: string[] | null;
};

let jobs: JobRow[] = [];
if (taskReady) {
  try {
    const listed = await listTasks(env, namespace) as { jobs?: JobRow[] };
    jobs = (listed.jobs ?? []).slice(0, 8);
  } catch {
    jobs = [];
  }
}

lines.push("", `${color.dim}最近任务（${namespace}）${color.reset}`);
if (jobs.length === 0) {
  lines.push("  还没有任务。");
} else {
  for (const job of jobs) {
    const id = job.id ?? "";
    if (!id || !recordOk) {
      lines.push(`  ${summarizeJob(job)}`);
      continue;
    }
    const raw = await getRecord(env, namespace, `task/${id}`);
    if (!raw) {
      lines.push(`  ${summarizeJob(job)}`);
      lines.push(`    ${color.dim}${cargoLine({ record: false, result: false, files: 0, filesOk: 0 })}${color.reset}`);
      continue;
    }
    let resultOk = false;
    let files = 0;
    let filesOk = 0;
    let programFromRecord = "";
    let stateLine = "";
    let jobWithState: typeof job = job;
    try {
      const record = JSON.parse(raw) as {
        program?: string;
        state?: MosTaskState;
        verified?: boolean;
        verifyReasons?: string[];
        outputs?: { bucket?: string; result?: string };
        files?: { bucket: string; key: string }[];
        ui?: { kind?: string; url?: string; note?: string };
      };
      programFromRecord = record.program ?? "";
      const mosState = record.state ?? (record.verified ? "succeeded" : undefined);
      stateLine = taskStateLine({
        state: mosState,
        verified: isVerified(record),
        ...(record.verifyReasons ? { verifyReasons: record.verifyReasons } : {}),
      });
      jobWithState = {
        ...job,
        program: programFromRecord || job.program,
        ...(mosState ? { state: mosState } : {}),
        ...(typeof record.verified === "boolean" ? { verified: record.verified } : {}),
      };
      if (record.outputs?.bucket && record.outputs.result) {
        if (record.outputs.result.startsWith("gui/")) {
          resultOk = true; // GUI 任务结果不在 stardust 对象键上
        } else {
          const body = await getFile(env, "", record.outputs.bucket, record.outputs.result);
          resultOk = body !== null;
        }
      }
      const fileRefs = Array.isArray(record.files) ? record.files : [];
      files = fileRefs.length;
      for (const ref of fileRefs) {
        const body = await getFile(env, namespace, ref.bucket, ref.key);
        if (body !== null) filesOk += 1;
      }
      if (record.ui?.kind) {
        const uiBit = record.ui.url ? `${record.ui.kind} ${record.ui.url}` : record.ui.kind;
        lines.push(`  ${summarizeJob(jobWithState)}`);
        lines.push(`    ${color.cyan}界面 ${uiBit}${color.reset}`);
        if (stateLine.includes("（")) lines.push(`    ${color.cyan}${stateLine}${color.reset}`);
        const note = cargoLine({ record: true, result: resultOk, files, filesOk });
        const painted = note === "账货可读" ? `${color.green}${note}${color.reset}` : `${color.cyan}${note}${color.reset}`;
        lines.push(`    ${painted}`);
        continue;
      }
    } catch {
      resultOk = false;
    }
    lines.push(`  ${summarizeJob(jobWithState)}`);
    // 摘要已经写了状态短语；这里只在核实原因需要展开时再补一行。
    if (stateLine.includes("（")) lines.push(`    ${color.cyan}${stateLine}${color.reset}`);
    const note = cargoLine({ record: true, result: resultOk, files, filesOk });
    const painted = note === "账货可读" ? `${color.green}${note}${color.reset}` : `${color.cyan}${note}${color.reset}`;
    lines.push(`    ${painted}`);
  }
}

console.log(lines.join("\n"));
