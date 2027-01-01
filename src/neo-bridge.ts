/**
 * Mos ↔ 新版 NeoAgent（C99 内核）桥接层：
 * 将 NeoAgent 新增的零 Token 健康诊断（doctor）、实时认知 Telemetry（JSON + Prometheus）、
 * 双人审批工单（approve）、目标闭环（goal）与 SHA-256 黑匣子审计核验（audit verify）
 * 安全、低延迟地暴露给 Mos Gateway、/metrics 与控制台。
 */
export type NeoBridgeTarget = {
  neoBin: string;
  neoConfig: string;
  cwd: string;
  timeoutMs?: number;
};

type ExecResult = { ok: boolean; code: number; stdout: string; stderr: string };

async function runNeoCmd(target: NeoBridgeTarget, args: string[]): Promise<ExecResult> {
  if (!(await Bun.file(target.neoBin).exists())) {
    return { ok: false, code: -1, stdout: "", stderr: `未找到 Neo 二进制：${target.neoBin}` };
  }
  const proc = Bun.spawn([target.neoBin, "-c", target.neoConfig, ...args], {
    cwd: target.cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => {
    try { proc.kill("SIGTERM"); } catch { /* ignore */ }
  }, target.timeoutMs ?? 8000);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { ok: code === 0, code, stdout: stdout.trim(), stderr: stderr.trim() };
  } finally {
    clearTimeout(timer);
  }
}

function parseJsonSafe<T>(raw: string, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function cleanNeoId(raw: string, label = "ID"): string {
  const id = raw.trim();
  if (!/^[a-zA-Z0-9._-]{1,80}$/.test(id)) throw new Error(`${label} 不合法`);
  return id;
}

export async function neoDoctor(target: NeoBridgeTarget): Promise<{ ok: boolean; report: Record<string, unknown> | null; error?: string }> {
  const res = await runNeoCmd(target, ["doctor", "-j"]);
  const parsed = parseJsonSafe<Record<string, unknown> | null>(res.stdout, null);
  return { ok: res.ok && parsed !== null, report: parsed, ...(res.ok ? {} : { error: res.stderr || res.stdout || `exit ${res.code}` }) };
}

export async function neoTelemetryJson(target: NeoBridgeTarget): Promise<{ ok: boolean; records: unknown[]; error?: string }> {
  const res = await runNeoCmd(target, ["telemetry", "-j"]);
  const parsed = parseJsonSafe<unknown[]>(res.stdout, []);
  return { ok: res.ok, records: Array.isArray(parsed) ? parsed : [], ...(res.ok ? {} : { error: res.stderr || `exit ${res.code}` }) };
}

export async function neoTelemetryProm(target: NeoBridgeTarget): Promise<string> {
  const res = await runNeoCmd({ ...target, timeoutMs: 3000 }, ["telemetry", "--prom"]);
  return res.ok ? res.stdout : "";
}

export async function neoApproveList(target: NeoBridgeTarget): Promise<{ ok: boolean; tickets: unknown[]; error?: string }> {
  const res = await runNeoCmd(target, ["approve", "list", "-j"]);
  const parsed = parseJsonSafe<unknown[]>(res.stdout, []);
  return { ok: res.ok, tickets: Array.isArray(parsed) ? parsed : [], ...(res.ok ? {} : { error: res.stderr || `exit ${res.code}` }) };
}

export async function neoApproveAction(
  target: NeoBridgeTarget,
  input: { action: "sign" | "reject" | "exec"; ticketId: string; by?: string; role?: string; reason?: string },
): Promise<{ ok: boolean; output: unknown; error?: string }> {
  const id = cleanNeoId(input.ticketId, "审批工单 ID");
  const args = ["approve", input.action, id, "-j"];
  if (input.action !== "exec" && input.by?.trim()) {
    args.push("--by", input.by.trim().slice(0, 64));
  }
  if (input.action === "sign" && input.role?.trim()) {
    args.push("--role", input.role.trim().slice(0, 64));
  }
  if (input.action === "reject" && input.reason?.trim()) {
    args.push("--reason", input.reason.trim().slice(0, 200));
  }
  const res = await runNeoCmd(target, args);
  const parsed = parseJsonSafe<unknown>(res.stdout, res.stdout || null);
  return { ok: res.ok, output: parsed, ...(res.ok ? {} : { error: res.stderr || res.stdout || `exit ${res.code}` }) };
}

export async function neoGoalList(target: NeoBridgeTarget): Promise<{ ok: boolean; goals: unknown[]; error?: string }> {
  const res = await runNeoCmd(target, ["goal", "list", "-j"]);
  const parsed = parseJsonSafe<unknown[]>(res.stdout, []);
  return { ok: res.ok, goals: Array.isArray(parsed) ? parsed : [], ...(res.ok ? {} : { error: res.stderr || `exit ${res.code}` }) };
}

export async function neoGoalStatus(target: NeoBridgeTarget, goalId: string): Promise<{ ok: boolean; goal: unknown; error?: string }> {
  const id = cleanNeoId(goalId, "Goal ID");
  const res = await runNeoCmd(target, ["goal", "status", id, "-j"]);
  const parsed = parseJsonSafe<unknown>(res.stdout, null);
  return { ok: res.ok, goal: parsed, ...(res.ok ? {} : { error: res.stderr || res.stdout || `exit ${res.code}` }) };
}

export async function neoAuditVerify(target: NeoBridgeTarget): Promise<{ ok: boolean; result: unknown; error?: string }> {
  const res = await runNeoCmd(target, ["audit", "verify", "-j"]);
  const parsed = parseJsonSafe<unknown>(res.stdout, res.stdout || null);
  return { ok: res.ok, result: parsed, ...(res.ok ? {} : { error: res.stderr || res.stdout || `exit ${res.code}` }) };
}
