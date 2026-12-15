/**
 * MOS 统一任务状态机。
 *
 * 四个分部各有自己的状态：dleveldb 存记录、s3dfs 存对象、stardust 跑任务、
 * Neo 说结论。对外只认这一套。关键约束是：
 * **stardust 的 succeeded 只代表进程退出码为 0，不代表结果已经落盘并被核实。**
 * 所以先落到 verifying，等结果与业务文件都读到了才写 succeeded。
 */

export type MosTaskState =
  | "submitted"
  | "scheduled"
  | "running"
  | "verifying"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "rejected"
  | "unknown";

const TERMINAL: ReadonlySet<MosTaskState> = new Set(["succeeded", "failed", "cancelled", "rejected"]);

const ALLOWED: Record<MosTaskState, readonly MosTaskState[]> = {
  submitted: ["scheduled", "running", "rejected", "cancelled"],
  scheduled: ["running", "rejected", "cancelled", "failed"],
  running: ["verifying", "failed", "cancelled"],
  verifying: ["succeeded", "failed", "cancelled"],
  succeeded: [],
  failed: [],
  cancelled: [],
  rejected: [],
  unknown: ["submitted", "scheduled", "running", "verifying", "succeeded", "failed", "cancelled", "rejected"],
};

export function isTerminal(state: MosTaskState): boolean {
  return TERMINAL.has(state);
}

export function canTransition(from: MosTaskState, to: MosTaskState): boolean {
  if (from === to) return true;
  return ALLOWED[from].includes(to);
}

/** stardust 的状态折进 MOS 状态机。succeeded 一律先落 verifying。 */
export function foldStardustStatus(status: string | undefined | null): MosTaskState {
  if (status === "queued") return "scheduled";
  if (status === "running") return "running";
  if (status === "succeeded") return "verifying";
  if (status === "failed") return "failed";
  if (status === "cancelled") return "cancelled";
  if (status === "rejected") return "rejected";
  return "unknown";
}

export type CompletionInput = {
  exitCode: number | null | undefined;
  resultPresent: boolean;
  resultBytes: number;
  filesExpected: number;
  filesPresent: number;
};

export type CompletionVerdict = {
  state: MosTaskState;
  verified: boolean;
  reasons: string[];
};

/**
 * 核实一件任务是否真的做完。
 * 退出码必须是 0，且至少有一件产物真的落在存储里：
 * 结果对象非空，或者声明的业务文件全齐（`copy-file` 这类只产出文件的程序标准输出本来就为空）。
 */
export function verifyCompletion(input: CompletionInput): CompletionVerdict {
  const reasons: string[] = [];
  if (typeof input.exitCode === "number" && input.exitCode !== 0) {
    reasons.push(`退出码 ${input.exitCode}`);
    return { state: "failed", verified: false, reasons };
  }
  if (typeof input.exitCode !== "number") {
    reasons.push("还没拿到退出码");
  }
  const filesDone = input.filesExpected > 0 && input.filesPresent >= input.filesExpected;
  const resultDone = input.resultPresent && input.resultBytes > 0;
  if (!resultDone && !filesDone) {
    if (input.filesExpected > 0) {
      reasons.push(`业务文件未齐（${input.filesPresent}/${input.filesExpected}）`);
    } else {
      reasons.push("结果对象缺失或为空");
    }
  } else if (input.filesExpected > 0 && input.filesPresent < input.filesExpected) {
    reasons.push(`业务文件未齐（${input.filesPresent}/${input.filesExpected}）`);
  }
  if (reasons.length > 0) {
    return { state: "verifying", verified: false, reasons };
  }
  return { state: "succeeded", verified: true, reasons: [] };
}

export function statePhrase(state: MosTaskState): string {
  if (state === "submitted") return "已提交";
  if (state === "scheduled") return "等候中";
  if (state === "running") return "运行中";
  if (state === "verifying") return "核对结果中";
  if (state === "succeeded") return "已完成并核实";
  if (state === "failed") return "失败";
  if (state === "cancelled") return "已取消";
  if (state === "rejected") return "被拒绝";
  return "状态不明";
}
