// 给本机 Neo Agent 看的状态。读 config/system.env。
const root = import.meta.dir + "/..";

function loadEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    out[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
  }
  return out;
}

const env = loadEnv(await Bun.file(`${root}/config/system.env`).text());
const recordPort = env.RECORD_PORT ?? "9820";
const s3Port = env.S3DFS_API_PORT ?? "9000";
const taskPort = env.STARDUST_API_PORT ?? "9740";
const queuePort = env.STARDUST_QUEUE_PORT ?? "9750";
const token = env.STARDUST_TOKEN ?? "";
const namespace = env.MOS_NAMESPACE || "mos";

type Probe = { up: boolean; status: number; body: unknown };

async function probe(url: string, headers?: Record<string, string>): Promise<Probe> {
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(2000) });
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    return { up: true, status: res.status, body };
  } catch {
    return { up: false, status: 0, body: null };
  }
}

function field(body: unknown, key: string): unknown {
  if (!body || typeof body !== "object") return undefined;
  return (body as Record<string, unknown>)[key];
}

const record = await probe(`http://127.0.0.1:${recordPort}/_dleveldb/chord/ping`);
const disk = await probe(`http://127.0.0.1:${s3Port}/_s3dfs/health`);
const task = await probe(`http://127.0.0.1:${taskPort}/health`);
const overview = await probe(`http://127.0.0.1:${taskPort}/v1/overview`, {
  authorization: `Bearer ${token}`,
});
const queue = await probe(`http://127.0.0.1:${queuePort}/`);

const part = process.argv[2] ?? "all";

const color = process.env.NO_COLOR
  ? { reset: "", bold: "", dim: "", green: "", red: "", cyan: "" }
  : { reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m", green: "\x1b[32m", red: "\x1b[31m", cyan: "\x1b[36m" };

function stateWord(ok: boolean, good: string, bad: string): string {
  return ok ? `${color.green}${good}${color.reset}` : `${color.red}${bad}${color.reset}`;
}

function width(text: string): number {
  let n = 0;
  for (const ch of text) n += (ch.codePointAt(0) ?? 0) > 0xff ? 2 : 1;
  return n;
}

function pad(text: string, columns: number): string {
  return text + " ".repeat(Math.max(0, columns - width(text)));
}

function brief(title: string, ok: boolean, good: string, bad: string, duty: string): string {
  return [
    `  ${color.cyan}${color.bold}${pad(title, 14)}${color.reset}  ${stateWord(ok, good, bad)}`,
    `  ${color.dim}${duty}${color.reset}`,
  ].join("\n");
}

if (part === "record") {
  console.log(record.up
    ? `${color.bold}分布式KVDB在正常服务。${color.reset} 节点、授权和要长期留下的状态可以写入，换一台机器也能查到。`
    : `${color.bold}分布式KVDB还没有起来。${color.reset} 状态暂时写不进去。`);
  process.exit(0);
}
if (part === "s3dfs") {
  const ok = disk.up && field(disk.body, "ok") === true;
  console.log(ok
    ? `${color.bold}分布式FS在正常服务。${color.reset} 程序保存的文件可以留下来，别的机器也能接着读。`
    : `${color.bold}分布式FS还没有就绪。${color.reset} 文件暂时不能在机器之间接着用。`);
  process.exit(0);
}

const diskOk = disk.up && field(disk.body, "ok") === true;
const workers = field(overview.body, "workers");
const alive = workers && typeof workers === "object" ? Number((workers as Record<string, unknown>).alive ?? 0) : 0;
const taskOk = task.up;
const queueOk = queue.up;

function jobPhrase(status: unknown): string {
  if (status === "succeeded") return "已完成";
  if (status === "running") return "正在进行";
  if (status === "queued") return "还在等候";
  if (status === "failed") return "没有完成";
  if (status === "cancelled") return "已取消";
  return "状态待确认";
}

if (part === "tasks") {
  if (!taskOk) {
    console.log(`${color.bold}分布式任务还没有起来。${color.reset} 交上来的工作暂时不会被执行。`);
    process.exit(0);
  }
  const onDuty = alive > 0 ? `现在有 ${alive} 名工人在岗。` : "还没有工人在岗，新的工作会先等着。";
  const jobs: string[] = [`${color.bold}分布式任务在正常承接。${color.reset} ${onDuty}`];
  const recent = field(overview.body, "recent");
  if (Array.isArray(recent) && recent.length > 0) {
    jobs.push("", `${color.dim}最近的工作${color.reset}`);
    for (const item of recent.slice(0, 5)) {
      if (!item || typeof item !== "object") continue;
      const job = item as Record<string, unknown>;
      const command = Array.isArray(job.command) ? job.command.join(" ") : "";
      const what = typeof job.shell === "string" && job.shell ? job.shell : command || "一项工作";
      const phrase = jobPhrase(job.status);
      const painted = job.status === "succeeded"
        ? `${color.green}${phrase}${color.reset}`
        : job.status === "failed"
          ? `${color.red}${phrase}${color.reset}`
          : `${color.cyan}${phrase}${color.reset}`;
      jobs.push(`  ${what}    ${painted}`);
    }
  } else {
    jobs.push("", "目前还没有留下工作记录。");
  }
  console.log(jobs.join("\n"));
  process.exit(0);
}

const taskReady = taskOk && queueOk;
const parts = [
  { ok: record.up, title: "分布式KVDB", up: "业务上要长期留下的状态放在这里，换一台机器也能查到。", down: "分布式KVDB还没有起来，状态暂时写不进去。" },
  { ok: diskOk, title: "分布式FS", up: "程序要保存的文件放在这里，写完之后别的机器可以接着读。", down: "分布式FS还没有起来，文件暂时不能在机器之间接着用。" },
  { ok: taskReady, title: "分布式任务", up: alive > 0 ? `交上来的工作会排队，再由合适的机器领取执行。现在有 ${alive} 名工人在岗。` : "交上来的工作会排队，再由合适的机器领取执行。还没有工人在岗。", down: "分布式任务还没有起来，新的工作还不会被执行。" },
  { ok: true, title: "Neo Agent", up: "你现在对话的就是它。它在本机查看这套系统，也可以把另外三部分拉起来。", down: "Neo Agent 还没有起来。" },
];
const running = parts.filter((item) => item.ok).length;
const lead = running === parts.length
  ? `${color.bold}分布式去中心化的 OS 在正常运行。${color.reset} 分布式KVDB、分布式FS、分布式任务和 Neo Agent 都在岗。业务放在命名空间 ${namespace}，可以提交，结果也能留下来。`
  : running === 0
    ? `${color.bold}分布式去中心化的 OS 还没有运行。${color.reset} 分布式KVDB、分布式FS、分布式任务和 Neo Agent 都没有起来。业务命名空间是 ${namespace}。`
    : `${color.bold}分布式去中心化的 OS 只运行了一部分。${color.reset} 四个部分里有 ${parts.length - running} 个没有起来，缺的那部分先不要依赖。业务命名空间是 ${namespace}。`;

console.log([
  lead,
  ...parts.map((item) => brief(item.title, item.ok, "正常", "未就绪", item.ok ? item.up : item.down)),
].join("\n\n"));
