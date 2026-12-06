import { spawnSync } from "node:child_process";
import type { GuiCapability } from "../place.ts";
import { hostOs } from "../place.ts";

function hasBin(name: string): boolean {
  const r = spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" });
  return r.status === 0 && Boolean(r.stdout?.trim());
}

/** 探测本机工人能提供的 GUI 能力（不启动会话）。 */
export function detectGuiCapability(platform = process.platform): GuiCapability {
  const os = hostOs(platform);
  if (os === "darwin") {
    return {
      local: true,
      vnc: false,
      webrtc: true, // 浏览器入口页；媒体轨未接
      rdp: false,
    };
  }
  if (os === "windows") {
    return {
      local: true,
      vnc: false,
      webrtc: true, // 浏览器入口页；RDP 桥未接
      rdp: false,
    };
  }
  // linux：私有 X 显示（Xvfb）+ 可选 x11vnc；Wayland+XWayland 有工具时同样走 vnc 外送槽。
  const privateDisplay = hasBin("Xvfb") || hasBin("weston") || hasBin("cage");
  const vnc = privateDisplay && hasBin("x11vnc");
  return {
    local: true,
    vnc,
    webrtc: vnc, // 过渡：用私有屏 VNC 满足 webrtc 运输请求，页面提示用 VNC/Websock 查看
    rdp: false,
  };
}
