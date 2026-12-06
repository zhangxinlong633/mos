import { spawnSync } from "node:child_process";
import type { UiTransport } from "../place.ts";
import type { GuiSession } from "./types.ts";
import { startViewerPage } from "./viewer.ts";

/** Windows：local 本机窗；webrtc 浏览器入口；rdp 预留。 */
export async function startWindowsGuiSession(transport: UiTransport): Promise<GuiSession> {
  if (transport === "rdp") {
    throw new Error("Windows RemoteApp/RDP 尚未接到 Mos。请暂用 local 或 webrtc。");
  }
  if (transport === "vnc") {
    throw new Error("Windows 上不走 VNC 私有屏路径。请用 local、webrtc，或将来的 rdp。");
  }

  if (transport === "webrtc") {
    const base = {
      kind: "webrtc" as const,
      note: "浏览器入口已打开。本机程序窗在当前会话；真 WebRTC 视频轨与 RDP 桥尚未接入。",
    };
    const viewer = await startViewerPage(base);
    spawnSync("cmd", ["/c", "start", "", viewer.url], { encoding: "utf8" });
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
      note: "将在本机 Windows 会话中启动窗口（仅本机可见）。",
    },
    env: {},
    stop: async () => {},
  };
}
