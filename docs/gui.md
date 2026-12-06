# 桌面程序怎么给人看见

| | |
| --- | --- |
| 读者 | 要把 Electron、Qt、原生窗接到任务上的人 |
| 本文回答 | 怎样只暴露这个程序的界面、三端各用什么、有哪些例程、WebRTC/RDP 停在哪一层 |
| 效力 | 设计 + 已实现部分。约束见 [CONSTRAINTS.md](../CONSTRAINTS.md)，合同见 [提交合同](contract.md) |

Matrix-OS，简写 Mos。批任务默认无界面。桌面 GUI 要看见页面时，**不**把工人真桌面用 VNC 整屏拖走——那样会看见别人的窗。隔离必须在显示面上完成：每任务一块私有屏或私有会话，再把这一块流出去。

## 总原则

```
程序 ──画在──▶ 私有显示面 / 私有会话
                    │
                    ▼
         RDP 或 WebRTC / VNC（只绑这一面）
                    │
                    ▼
         连接信息写入 task/<id>.ui，人打开看
```

| 要守住的 | 含义 |
| --- | --- |
| 只有这个程序 | 私有屏上本来就只有它；或 RemoteApp / 单窗捕获只发它 |
| 协议是邮差 | RDP、WebRTC、VNC 搬运像素和输入，不代替隔离 |
| 宿主网络 | 流媒体走工人自己的网络；Mos 不另做虚拟套接字 |
| 对不上就说明 | 工人无 GUI 能力时不改派硬跑 |
| 结束即拆 | 任务结束拆掉私有屏与流 |
| 不进 seatbelt 批任务笼 | GUI 由 `operate` 在本机拉起，避免 macOS 沙箱禁读显示与家目录 |

清单字段：`ui: "desktop"`，可选 `uiTransport: local | vnc | webrtc | rdp`（默认 `local`）。入口在 `task/<id>.ui`（`kind` / `url` / `note` 等）。

## 三端怎么做（实现状态）

| 工人系统 | 隔离（显示面） | 外送 | 现状 |
| --- | --- | --- | --- |
| **linux** | **Xvfb 私有显示**（X11 笼；Wayland+XWayland 为目标） | `vnc` 起 **x11vnc**（localhost）；`webrtc` 另开浏览器入口页并附带 VNC 说明 | 已接：需 `Xvfb`；外送另需 `x11vnc` |
| **windows** | 本机会话弹窗 | `local`；`webrtc` 浏览器入口页 | `local` / `webrtc` 入口已接；**RDP/RemoteApp 未接** |
| **darwin** | **本机登录会话**弹窗 | `local`；`webrtc` 浏览器入口页 | `local` / `webrtc` 入口已接；私有屏 VNC、ScreenCaptureKit 单窗流 **未接** |

Linux「XWayland 那一套」落地顺序：先 Xvfb 私有笼 → 再换私有 Wayland 并用 XWayland 进笼。外送顺序：x11vnc → 真 WebRTC 媒体轨。

当前 `webrtc` 在各端先提供 **浏览器入口页**（`src/gui/viewer.ts`），不是完整视频轨。Linux 上若有 x11vnc，页内会写明仅含本任务私有屏的 `vnc://127.0.0.1:…`。

## 例程与验收

```bash
sh scripts/up.sh
bun scripts/gui-run.ts
```

`gui-run` 探测本机 `gui` 能力，只跑对得上的清单；对不上的打印「跳过」与原因。

| 清单 | `uiTransport` | 内容 | 典型本机 |
| --- | --- | --- | --- |
| `programs/gui-demo.json` | local | 对话框（约 3 秒） | darwin / linux / windows |
| `programs/gui-notify.json` | local | 系统通知 | 同上 |
| `programs/gui-page.json` | local | 用系统浏览器打开本机 HTML | 同上 |
| `programs/gui-webrtc.json` | webrtc | 对话框 + 浏览器入口页（`task.ui.url`） | darwin / windows；linux 需工具链 |
| `programs/gui-vnc.json` | vnc | 私有屏 + localhost VNC | **仅 linux**（需 Xvfb+x11vnc） |
| `programs/gui-rdp.json` | rdp | RemoteApp 占位 | **仅 windows**；能力未接时跳过 |

演示逻辑在 `src/gui/demo-app.ts`（参数 `dialog` / `notify` / `page`）。

单提一个：

```bash
printf '%s\n' '{"op":"submit","program":"programs/gui-webrtc.json"}' | bun src/operate.ts
```

darwin 上一次完整 `gui-run` 的预期：四个通过（demo / notify / page / webrtc），`gui-vnc` 与 `gui-rdp` 跳过。

## WebRTC、VNC 与 RDP

| 协议 | 角色 | 现状 |
| --- | --- | --- |
| **local** | 只在工人显示器/会话上看 | 三端例程已接 |
| **VNC** | Linux 私有屏外送 | `uiTransport: vnc`；localhost，仅该 Xvfb |
| **WebRTC** | 浏览器看入口；目标为私有屏/单窗流 | 入口页已接；媒体轨未接；linux 可附 VNC 说明 |
| **RDP** | Windows 单应用首选 | 合同与清单已留位；运行时未接 |

领取：`uiTransport` 与 `detectGuiCapability()` 对不上 → 说明缺哪种能力，不改派。

## 不做的事

1. VNC/RDP 附着在用户已登录的真桌面上再「裁窗」当安全边界。  
2. 在 Neo 聊天里内嵌任意原生窗宿主。  
3. 为 GUI 在 Mos 里重写一套虚拟显示协议替代宿主。  
4. 把 GUI 丢进 stardust seatbelt 批任务笼（与显示/家目录冲突）。

## 代码落点

| 路径 | 作用 |
| --- | --- |
| `src/place.ts` | `ui` / `uiTransport` 与节点 `gui` 能力匹配 |
| `src/gui/capability.ts` | 探测本机 GUI 能力 |
| `src/gui/session.ts` | 按系统起会话并跑命令 |
| `src/gui/linux.ts` / `darwin.ts` / `windows.ts` | 三端会话 |
| `src/gui/viewer.ts` | 浏览器入口页 |
| `src/gui/demo-app.ts` | 对话框 / 通知 / 页面演示 |
| `programs/gui-*.json` | 六份例程清单 |
| `scripts/gui-run.ts` | 按能力批量验收 |

Android、iOS、FreeBSD 等其他宿主上，后台与 GUI **原则上都可以**，但要按该系统自己的工人与显示模型接入，见 [其他宿主](hosts.md)。

还没做的项见 [后面要做的事](todo.md)。运维入口见 [日常运维](ops.md)。
