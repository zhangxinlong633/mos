import { checkNamespace, checkSubject, parseRole } from "./grant.ts";

export type SystemControlAction =
  | "overview"
  | "diagnose"
  | "capacity"
  | "usage"
  | "logs"
  | "members"
  | "quota_get"
  | "quota_set"
  | "grant_list"
  | "grant_set"
  | "grant_drop"
  | "backup"
  | "upgrade_self"
  | "renew";

export type SystemControlPlan = {
  action: SystemControlAction;
  need: "read" | "ops";
  script: string;
  args: string[];
  namespace: string;
  audit: boolean;
  target: string;
};

function field(obj: Record<string, unknown>, key: string, max = 500): string | undefined {
  const value = obj[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`${key} 要是字符串。`);
  const text = value.trim();
  if (text.length > max) throw new Error(`${key} 太长。`);
  return text;
}

function required(obj: Record<string, unknown>, key: string, max = 500): string {
  const value = field(obj, key, max);
  if (!value) throw new Error(`需要 ${key}。`);
  return value;
}

function quotaValue(obj: Record<string, unknown>, key: string): number | undefined {
  const raw = obj[key];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 1_000_000_000) {
    throw new Error(`${key} 要是 0 到 1000000000 之间的数字。`);
  }
  return raw;
}

/**
 * 把 Neo 的结构化请求折成固定脚本和参数。这里不拼 shell，
 * 也不接受脚本路径、任意参数或密钥值。
 */
export function planSystemControl(input: unknown, context: { namespace: string }): SystemControlPlan {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("系统控制参数要是对象。");
  const req = input as Record<string, unknown>;
  const action = required(req, "action", 64) as SystemControlAction;
  const asked = field(req, "namespace", 63);
  const askedNamespace = asked ? checkNamespace(asked) : undefined;
  const baseNamespace = checkNamespace(context.namespace);
  const namespaceArgument = new Set<SystemControlAction>(["quota_get", "quota_set", "grant_set", "grant_drop"]);
  const targetScoped = new Set<SystemControlAction>(["quota_get", "quota_set"]);
  if (askedNamespace && askedNamespace !== baseNamespace && !namespaceArgument.has(action)) {
    throw new Error(`${action} 只查看入口命名空间 ${baseNamespace}。`);
  }
  const targetNamespace = askedNamespace ?? baseNamespace;
  // 配额看目标命名空间；授权记录是系统级管理，要入口命名空间的运维角色。
  const namespace = targetScoped.has(action) ? targetNamespace : baseNamespace;
  const read = (script: string, args: string[], target: string): SystemControlPlan => ({
    action, need: "read", script, args, namespace, audit: false, target,
  });
  const maintain = (script: string, args: string[], target: string): SystemControlPlan => ({
    action, need: "ops", script, args, namespace, audit: true, target,
  });

  switch (action) {
    case "overview":
      return read("scripts/mos-status.ts", [], "cluster");
    case "diagnose":
      return read("scripts/mos-diag.ts", ["all"], "cluster");
    case "capacity":
      return read("scripts/mos-scale.ts", [], "capacity");
    case "usage":
      return read("scripts/mos-usage.ts", [], `usage/${namespace}`);
    case "logs": {
      const job = field(req, "job", 128);
      if (job && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(job)) throw new Error("job 编号不合法。");
      const query = field(req, "query", 500) ?? "";
      const args = job === undefined && !query ? [] : [job ?? "", query];
      return read("scripts/mos-logs.ts", args, job ? `task/${job}` : `logs/${namespace}`);
    }
    case "members":
      return read("scripts/mos-member.ts", ["list", "--json"], "members");
    case "quota_get":
      return read("scripts/mos-quota.ts", ["get", namespace], `quota/${namespace}`);
    case "quota_set": {
      const pairs = (["concurrent", "cpuHours", "gpuHours", "storageMiB"] as const)
        .flatMap((key) => {
          const value = quotaValue(req, key);
          return value === undefined ? [] : [`${key}=${value}`];
        });
      if (!pairs.length) throw new Error("quota_set 至少要写一个配额项。");
      return maintain("scripts/mos-quota.ts", ["set", namespace, ...pairs], `quota/${namespace}`);
    }
    case "grant_list":
      return { ...read("scripts/mos-grant.ts", ["list"], "grants"), need: "ops" };
    case "grant_set": {
      const subject = checkSubject(required(req, "subject", 64));
      const role = parseRole(required(req, "role", 16));
      return maintain("scripts/mos-grant.ts", ["set", subject, targetNamespace, role], `grant/${subject}@${targetNamespace}`);
    }
    case "grant_drop": {
      const subject = checkSubject(required(req, "subject", 64));
      return maintain("scripts/mos-grant.ts", ["drop", subject, targetNamespace], `grant/${subject}@${targetNamespace}`);
    }
    case "backup":
      return maintain("scripts/mos-backup.ts", [], "backup");
    case "upgrade_self":
      return maintain("scripts/mos-upgrade.ts", [], "local-worker");
    case "renew":
      return maintain("scripts/mos-member.ts", ["renew"], "members");
    default:
      throw new Error(`不认识的系统动作 ${JSON.stringify(action)}。`);
  }
}
