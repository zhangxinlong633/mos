import { spawn } from "node:child_process";
import { hostOs, type UiTransport } from "../place.ts";
import { startDarwinGuiSession } from "./darwin.ts";
import { startLinuxGuiSession } from "./linux.ts";
import type { GuiSession, UiAttachment } from "./types.ts";
import { startViewerPage } from "./viewer.ts";
import { startWindowsGuiSession } from "./windows.ts";

export async function startGuiSession(transport: UiTransport, platform = process.platform): Promise<GuiSession> {
  const os = hostOs(platform);
  if (os === "darwin") return startDarwinGuiSession(transport);
  if (os === "windows") return startWindowsGuiSession(transport);
  return startLinuxGuiSession(transport);
}

async function withPortal(session: GuiSession): Promise<GuiSession> {
  if (session.ui.url) return session;
  const viewer = await startViewerPage({
    ...session.ui,
    note: `${session.ui.note} 驾驶台可打开下方入口页；真窗仍在工人船显示器。`,
  });
  const prevStop = session.stop;
  return {
    ui: {
      ...session.ui,
      url: viewer.url,
      note: `${session.ui.note} · 驾驶台入口已挂起`,
    },
    env: session.env,
    stop: async () => {
      await viewer.stop();
      await prevStop();
    },
  };
}

export async function runCommandWithGui(input: {
  command: string[];
  transport: UiTransport;
  timeoutSec?: number;
  extraEnv?: Record<string, string>;
  /** 程序结束后入口页再挂住多少秒。 */
  uiHoldSec?: number;
  /** 没有 url 时补一页浏览器入口（给平板驾驶台）。 */
  ensurePortal?: boolean;
  /** true：返回前等挂住结束；false：后台挂住，立刻返回。 */
  awaitUiHold?: boolean;
}): Promise<{ exitCode: number; log: string; ui: UiAttachment }> {
  let session = await startGuiSession(input.transport);
  if (input.ensurePortal) session = await withPortal(session);
  const timeoutSec = input.timeoutSec ?? 120;
  const holdDefault = input.transport === "webrtc" || input.transport === "vnc" ? 4 : 0;
  const uiHoldSec = input.uiHoldSec ?? holdDefault;
  const awaitUiHold = input.awaitUiHold !== false;
  const [file, ...args] = input.command;
  if (!file) {
    await session.stop();
    throw new Error("command 为空");
  }
  let exitCode = 1;
  let log = "";
  try {
    const child = spawn(file, args, {
      env: { ...process.env, ...session.env, ...input.extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", (b: Buffer) => {
      log += b.toString("utf8");
    });
    child.stderr?.on("data", (b: Buffer) => {
      log += b.toString("utf8");
    });
    exitCode = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve(124);
      }, timeoutSec * 1000);
      child.on("error", reject);
      child.on("exit", (code) => {
        clearTimeout(timer);
        resolve(code ?? 1);
      });
    });
  } catch (err) {
    await session.stop();
    throw err;
  }

  const ui = session.ui;
  if (uiHoldSec > 0) {
    if (awaitUiHold) {
      await new Promise((r) => setTimeout(r, uiHoldSec * 1000));
      await session.stop();
    } else {
      void (async () => {
        await new Promise((r) => setTimeout(r, uiHoldSec * 1000));
        await session.stop();
      })();
    }
  } else {
    await session.stop();
  }
  return { exitCode, log, ui };
}
