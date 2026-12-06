import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import type { UiTransport } from "../place.ts";
import type { GuiSession } from "./types.ts";
import { startViewerPage } from "./viewer.ts";

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (!addr || typeof addr === "string") {
        s.close();
        reject(new Error("没有空闲端口"));
        return;
      }
      const port = addr.port;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

function stopProc(child: ChildProcess | null): void {
  if (!child?.pid) return;
  try {
    child.kill("SIGTERM");
  } catch {
    // ignore
  }
}

/**
 * Linux 私有显示：Xvfb；vnc/webrtc 时绑 x11vnc，并可选打开浏览器入口页。
 */
export async function startLinuxGuiSession(transport: UiTransport): Promise<GuiSession> {
  const displayNum = 70 + Math.floor(Math.random() * 20);
  const display = `:${displayNum}`;
  const children: ChildProcess[] = [];
  let stopViewer: (() => Promise<void>) | null = null;

  const xvfb = spawn("Xvfb", [display, "-screen", "0", "1280x720x24", "-nolisten", "tcp"], {
    stdio: "ignore",
    detached: true,
  });
  children.push(xvfb);
  await sleep(400);
  if (xvfb.exitCode !== null) {
    throw new Error("Xvfb 没有起来。请安装 Xvfb 后再跑 Linux 桌面 GUI 任务。");
  }

  const env = { DISPLAY: display };
  let ui: GuiSession["ui"] = {
    kind: "local",
    note: `私有显示 ${display}（Xvfb）。本机可用 DISPLAY=${display} 查看；未启 VNC 外送。`,
    display,
  };

  if (transport === "vnc" || transport === "webrtc") {
    const rfbPort = await freePort();
    const vnc = spawn(
      "x11vnc",
      ["-display", display, "-rfbport", String(rfbPort), "-localhost", "-nopw", "-forever", "-shared", "-quiet"],
      { stdio: "ignore", detached: true },
    );
    children.push(vnc);
    await sleep(500);
    if (vnc.exitCode !== null) {
      for (const c of children) stopProc(c);
      throw new Error("x11vnc 没有起来。请安装 x11vnc，或改用 uiTransport: local。");
    }
    ui = {
      kind: transport === "webrtc" ? "webrtc" : "vnc",
      url: `vnc://127.0.0.1:${rfbPort}`,
      rfbPort,
      display,
      note: transport === "webrtc"
        ? `私有屏 ${display} 经 VNC 外送（WebRTC 媒体轨未接；用 VNC 客户端或下方浏览器页说明）。`
        : `私有屏 ${display} 的 VNC：vnc://127.0.0.1:${rfbPort}（localhost，仅含本任务）。`,
    };
    if (transport === "webrtc") {
      const viewer = await startViewerPage(ui);
      stopViewer = viewer.stop;
      ui = { ...ui, url: viewer.url };
      spawnSync("sh", ["-c", `xdg-open "${viewer.url}" >/dev/null 2>&1 || true`], { encoding: "utf8" });
    }
  }

  return {
    ui,
    env,
    stop: async () => {
      if (stopViewer) await stopViewer();
      for (const c of children.reverse()) stopProc(c);
      await sleep(100);
    },
  };
}
