/**
 * Neo 工作台的斜杠命令。
 *
 * 命令在本地直接读 Mos 的 API 出卡片，不绕模型：
 * 值班、任务、审计这些是确定性查询，走模型既慢又可能说错。
 */

export type ParsedSlash = {
  name: string;
  args: string[];
  raw: string;
};

export type SlashCommand = {
  name: string;
  usage: string;
  description: string;
  /** 需要参数时的提示。 */
  hint?: string;
};

export const SLASH_COMMANDS: SlashCommand[] = [
  { name: "status", usage: "/status", description: "四分部在岗与任务运行时" },
  { name: "tasks", usage: "/tasks [数量]", description: "最近任务列表" },
  { name: "task", usage: "/task <id>", description: "单个任务详情与账货", hint: "任务编号" },
  { name: "submit", usage: "/submit <清单> [--wait]", description: "提交程序清单", hint: "programs/echo.json" },
  { name: "code", usage: "/code <目标>", description: "让 Neo 在你的工作区做代码改动", hint: "例如 给 place.ts 加一条匹配" },
  { name: "files", usage: "/files", description: "分布式FS 里的业务文件" },
  { name: "audit", usage: "/audit [数量]", description: "最近管理动作留痕" },
  { name: "nodes", usage: "/nodes", description: "统一节点身份与心跳" },
  { name: "model", usage: "/model [名字]", description: "查看或切换本轮模型" },
  { name: "clear", usage: "/clear", description: "清掉当前会话上下文" },
  { name: "help", usage: "/help", description: "列出所有命令" },
];

/** 命令名只允许小写字母、数字和连字符，避免把 `/path/to/file` 当命令。 */
const NAME_RE = /^[a-z][a-z0-9-]*$/;

/**
 * 只认行首的 `/命令`；首尾空白容错（聊天里常带尾空格），
 * 但含斜杠的绝对路径不会被当成命令。
 */
export function parseSlash(input: string): ParsedSlash | null {
  const raw = input;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return null;
  const parts = trimmed.slice(1).split(/\s+/).filter(Boolean);
  const name = parts[0];
  if (!name || !NAME_RE.test(name)) return null;
  return { name, args: parts.slice(1), raw };
}

export function slashSuggestions(prefix: string): SlashCommand[] {
  const p = prefix.startsWith("/") ? prefix.slice(1) : prefix;
  if (!p) return SLASH_COMMANDS;
  const lower = p.toLowerCase();
  return SLASH_COMMANDS.filter((cmd) => cmd.name.startsWith(lower));
}

export function findCommand(name: string): SlashCommand | undefined {
  return SLASH_COMMANDS.find((cmd) => cmd.name === name);
}
