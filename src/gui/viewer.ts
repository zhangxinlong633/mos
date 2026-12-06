import type { Server } from "bun";
import { createServer } from "node:net";
import type { UiAttachment } from "./types.ts";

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

function pageHtml(ui: UiAttachment): string {
  const vnc = ui.rfbPort
    ? `<p class="vnc">VNC（仅本任务私有屏）：<code>vnc://127.0.0.1:${ui.rfbPort}</code></p>`
    : "";
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>Mos GUI</title>
  <style>
    :root { color-scheme: dark; }
    body {
      margin: 0; min-height: 100dvh; display: grid; place-items: center;
      font-family: "SF Pro Text", "PingFang SC", system-ui, sans-serif;
      background: radial-gradient(900px 500px at 20% 0%, #1c2a38, #10161d 60%);
      color: #e8eef4; line-height: 1.5; padding: 1.5rem;
    }
    .card {
      width: min(36rem, 100%); background: #1a222c; border: 1px solid #2a3542;
      border-radius: 16px; padding: 1.4rem 1.5rem;
    }
    h1 { margin: 0 0 0.5rem; font-size: 1.45rem; }
    .kind { color: #3d9cf0; font-weight: 650; margin: 0 0 0.75rem; }
    .note { margin: 0; color: #c5d0db; }
    .vnc, .hint { color: #8b9aab; font-size: 0.92rem; }
    code { background: #121820; padding: 0.1em 0.35em; border-radius: 6px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Matrix-OS 界面入口</h1>
    <p class="kind">${ui.kind}</p>
    <p class="note">${ui.note}</p>
    ${vnc}
    <p class="hint">真 WebRTC 媒体轨尚未接入。本页是驾驶台可打开的入口；local 真窗仍在工人船显示器。</p>
  </div>
</body>
</html>`;
}

/** 本机浏览器入口页（WebRTC 桥接前的门面）。 */
export async function startViewerPage(ui: UiAttachment): Promise<{ url: string; stop: () => Promise<void> }> {
  const port = await freePort();
  const server: Server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch() {
      return new Response(pageHtml(ui), { headers: { "content-type": "text/html; charset=utf-8" } });
    },
  });
  return {
    url: `http://127.0.0.1:${port}/`,
    stop: async () => {
      server.stop(true);
    },
  };
}
