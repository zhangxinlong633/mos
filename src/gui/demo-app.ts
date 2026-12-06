// 跨平台 GUI 烟雾。用法：bun src/gui/demo-app.ts [dialog|notify|page]
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { hostOs } from "../place.ts";

const mode = (process.argv[2] ?? "dialog") as "dialog" | "notify" | "page";
const os = hostOs();
const root = path.resolve(import.meta.dir, "../..");

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

if (mode === "page") {
  const dir = path.join(root, "var", "gui");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `page-${Date.now().toString(36)}.html`);
  writeFileSync(file, `<!doctype html><meta charset="utf-8"/><title>Mos</title>
<body style="font-family:system-ui;padding:2rem"><h1>Matrix-OS</h1><p>本机页面例程（GUI page）。</p></body>`);
  if (os === "darwin") {
    const r = spawnSync("open", [file], { encoding: "utf8" });
    if (r.status !== 0) fail(r.stderr || "open 失败");
  } else if (os === "windows") {
    const r = spawnSync("cmd", ["/c", "start", "", file], { encoding: "utf8" });
    if (r.status !== 0) fail(r.stderr || "start 失败");
  } else {
    const r = spawnSync("sh", ["-c", `xdg-open "${file}" || sensible-browser "${file}" || xdg-open "${file}"`], {
      encoding: "utf8",
      env: process.env,
    });
    if (r.status !== 0) fail(r.stderr || "xdg-open 失败");
  }
  console.log(`gui-demo ok page ${file}`);
  process.exit(0);
}

if (os === "darwin") {
  if (mode === "notify") {
    const r = spawnSync("osascript", ["-e", 'display notification "Matrix-OS GUI 通知例程" with title "Mos"'], {
      encoding: "utf8",
    });
    if (r.status !== 0) fail(r.stderr || "notification 失败");
    console.log("gui-demo ok darwin notify");
    process.exit(0);
  }
  const r = spawnSync("osascript", ["-e", 'display dialog "Matrix-OS GUI 对话框" buttons {"好"} default button 1 with title "Mos" giving up after 3'], {
    encoding: "utf8",
  });
  if (r.status !== 0) fail(r.stderr || "osascript 失败");
  console.log("gui-demo ok darwin dialog");
  process.exit(0);
}

if (os === "windows") {
  if (mode === "notify") {
    const ps = `Add-Type -AssemblyName System.Windows.Forms; $n=New-Object System.Windows.Forms.NotifyIcon; $n.Icon=[System.Drawing.SystemIcons]::Information; $n.Visible=$true; $n.ShowBalloonTip(2000,'Mos','Matrix-OS GUI 通知例程',[System.Windows.Forms.ToolTipIcon]::Info); Start-Sleep -Seconds 3; $n.Dispose()`;
    const r = spawnSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8" });
    if (r.status !== 0) fail(r.stderr || "balloon 失败");
    console.log("gui-demo ok windows notify");
    process.exit(0);
  }
  const r = spawnSync("powershell", ["-NoProfile", "-Command", "[System.Reflection.Assembly]::LoadWithPartialName('System.Windows.Forms') | Out-Null; [System.Windows.Forms.MessageBox]::Show('Matrix-OS GUI 对话框','Mos')"], {
    encoding: "utf8",
  });
  if (r.status !== 0) fail(r.stderr || "MessageBox 失败");
  console.log("gui-demo ok windows dialog");
  process.exit(0);
}

// linux
if (mode === "notify") {
  const r = spawnSync("notify-send", ["Mos", "Matrix-OS GUI 通知例程"], { encoding: "utf8", env: process.env });
  if (r.status === 0) {
    console.log("gui-demo ok linux notify");
    process.exit(0);
  }
  // 退回短时对话框
}

const trials: [string, string[]][] = [
  ["zenity", ["--info", "--title=Mos", "--text=Matrix-OS GUI 对话框", "--timeout=3"]],
  ["kdialog", ["--msgbox", "Matrix-OS GUI 对话框", "--title", "Mos"]],
  ["xmessage", ["-center", "-timeout", "3", "Matrix-OS GUI 对话框"]],
  ["python3", ["-c", "import tkinter as t; r=t.Tk(); r.title('Mos'); t.Label(r,text='Matrix-OS GUI 对话框',padx=24,pady=24).pack(); r.after(3000,r.destroy); r.mainloop()"]],
];
for (const [bin, args] of trials) {
  const r = spawnSync(bin, args, { encoding: "utf8", env: process.env });
  if (r.status === 0) {
    console.log(`gui-demo ok linux via ${bin}`);
    process.exit(0);
  }
}
fail("Linux 上没有可用的对话框/通知工具。");
