import { spawnSync } from "node:child_process";
import type { UiTransport } from "../place.ts";
import type { GuiSession } from "./types.ts";
import { startViewerPage } from "./viewer.ts";

/**
 * macOS：本机会话弹窗；webrtc 另开浏览器入口页（媒体轨未接）。
 */
export async function startDarwinGuiSession(transport: UiTransport): Promise<GuiSession> {
  if (transport === "rdp") {
    throw new Error("macOS 不提供 RDP 单应用发布。请用 local 或 webrtc（浏览器入口）。");
  }
  if (transport === "vnc") {
    throw new Error("macOS 上私有屏 VNC 尚未接入。请用 local 或 webrtc。");
  }

  if (transport === "webrtc") {
    const base = {
      kind: "webrtc" as const,
      note: "浏览器入口已打开。本机程序窗在登录会话；真 WebRTC 视频轨尚未接入。",
    };
    const viewer = await startViewerPage(base);
    spawnSync("open", [viewer.url], { encoding: "utf8" });
    return {
      ui: { ...base, url: viewer.url },
      env: {},
      stop: async () => {
        await viewer.stop();
      },
    };
  }

  return {
    ui: {
      kind: "local",
      note: "本机登录会话将弹出该程序窗口（仅此工人显示器前可见；非远程拖桌面）。",
    },
    env: {},
    stop: async () => {},
  };
}
