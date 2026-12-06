# 其他宿主：后台与 GUI

| | |
| --- | --- |
| 读者 | 想把 Android、iOS、FreeBSD 等接进舰队的人 |
| 本文回答 | 承认本机之后，别的 OS 能不能跑后台、能不能跑 GUI，各自差在哪 |
| 效力 | 方向。现状以 [能做什么](scope.md)、[桌面程序怎么给人看见](gui.md) 为准 |

Matrix-OS，简写 Mos。它站在宿主上面，不另写内核。因此：**原则上任何能当「船」的系统都可以加入**——前提是那艘船上有人对得上的工人，能按本系统的方式拉起进程（或应用），并按合同读写账与慢货。

不是「一份二进制到处跑」。是「同一套命名空间与领取规则，在每种宿主上用该宿主自己的办法执行」。

## 后台（无界面任务）

| 条件 | 含义 |
| --- | --- |
| 清单标对 `os` / `arch` | 例如 `freebsd`、`android`、`ios`；对不上就说明，不改派 |
| 该船上有工人 | 能领取、能启动这份程序（fork、posix_spawn、或平台规定的启动方式） |
| 账与货 | 能调分布式 KVDB / S3DFS（或经本机代理）；慢货仍是关好的对象 |

| 宿主 | 后台是否「可以」 | 现状 |
| --- | --- | --- |
| linux / darwin | 可以 | 已接（本机工人 + stardust） |
| windows | 可以（方向） | 组件与 GUI 路径未完全接上 |
| **freebsd** | 可以（方向） | POSIX 可编译；**尚未当验证节点跑过** |
| **android** | 可以，但不是桌面那套 fork | 需 Android 工人（服务/进程）；清单标 `android`；常经 ART/应用组件启动，不是随便 exec 任意 ELF 当系统命令 |
| **ios** | 可以，但更严 | 需在系统允许的扩展/应用内工人；后台寿命、沙箱、分发受 Apple 约束；清单标 `ios` |
| 其他（如 openbsd、嵌入式 Linux） | 同理 | 有工人 + 对得上标记即可谈接入 |

Wasm（`runtime: wasm`）可作跨宿主的小模块路径，默认关闭；仍不把 dleveldb/s3dfs/neo 放进 Wasm。

## GUI（有界面）

**也可以，但必须按该 OS 的显示模型各做一截**——与 linux / darwin / windows 已写的分工相同：私有显示面或本机会话 + 外送邮差，不拖别人的真桌面。

| 宿主 | GUI 方向 | 外送举例 | 现状 |
| --- | --- | --- | --- |
| linux | 私有 Wayland/XWayland 或 Xvfb | WebRTC / VNC | Xvfb+VNC 与浏览器入口已接一部分 |
| darwin | 本机会话；目标虚拟屏+单窗捕获 | WebRTC | local + 浏览器入口已接 |
| windows | 本机会话；目标 RemoteApp | RDP / WebRTC | local + 浏览器入口；RDP 未接 |
| **freebsd** | 近似 linux（X11/Wayland） | VNC / WebRTC | 未接 |
| **android** | Activity / 悬浮窗 / 虚拟显示（系统 API） | 投屏协议、WebRTC；或只在本机亮屏 | 未接；须遵守前台服务与权限 |
| **ios** | UIKit / SwiftUI 界面在本应用内 | 本机可见为主；系统级远程桌面能力受限 | 未接；不能假设任意 VNC 整机 |

移动端要点：

1. **后台与 GUI 常常拆开**：后台用工人服务算完交文件；要给人看时再拉起界面或推通知打开 Activity。  
2. **不能**把手机当「免越狱的通用 Xvfb」。隔离与可见性跟桌面 OS 不同。  
3. 合同仍用 `ui: desktop` 或将来扩展为 `ui: activity` 等；运输仍是 `local | webrtc | …`，按能力领取。

## 一张总图

```
任意宿主船
  ├─ 工人（按本 OS 启动程序）
  ├─ 后台任务 ──▶ 账（KV）+ 慢货（S3DFS）
  └─ GUI 任务 ──▶ 本 OS 私有界面/会话 ──邮差──▶ task.ui 入口
```

舰队统一的是命名空间、领取规则、账货合同；**不统一**内核、不统一一套 GUI 协议打天下。

## 不做的事

1. 声称 Android/iOS/FreeBSD 已经和 darwin 一样验证过。  
2. 一份 linux 二进制改个标记就在手机上跑。  
3. 为了「全能」在 Mos 里实现手机内核或完整远程桌面替代系统。  
4. 无对应工人时改派到别的 OS 硬跑。

## 客户端连接（推荐先做）

Android / iOS **不必先当工人船**。可以先做**客户端**：连到已有 Mos 节点（账、货、活、话的 HTTP/API 与 `task.ui` 入口），在手机上提交、查看、打开界面流。

| 角色 | 手机上做什么 | 算力/GUI 在哪 |
| --- | --- | --- |
| **客户端** | 登录/令牌、选命名空间、提交清单、看值班与任务状态、打开 `task.ui.url`（浏览器或应用内 WebRTC/页面） | 仍在 linux/darwin/windows 等工人船上 |
| **工人船** | 本机领取并执行（含后台服务、本机弹窗） | 在手机上；权限与寿命另立项 |

### 现成控制台（浏览器）

本仓库已带 **Next 控制台 + Bun API 网关**，不装 App：

```bash
# 工人船（或本机开发机）上集群已 up
sh scripts/mos-cockpit.sh   # Next 控制台 :3000 + Bun 网关 :9780
# 只要 API：
sh scripts/mos-client.sh    # 或 bun apps/gateway/src/main.ts
```

控制台默认 `http://127.0.0.1:3000/console`（`WEB_PORT` 可改）。API 网关默认 `9780`（`CLIENT_PORT`）。网关绑 `0.0.0.0`。手机同一 Wi‑Fi 打开控制台局域网地址即可。

| 能力 | 说明 |
| --- | --- |
| 值班 | `/api/status`：四分部、运行时、uptime、load、任务摘要、上传计数；驾驶台 Chart.js 环图/趋势 |
| 存储 | `/api/storage`（也并入 status）：KVDB / FS 是否就绪、丢失对象、任务记录数、账货用语 |
| 任务 CRUD | `GET/PUT/DELETE /api/tasks/:id`；列表含账货与运行时状态；详情按 GUI/批任务隐藏空字段；可改 `task.ui.note` |
| 产物 | `GET /api/artifacts?job=&kind=log\|result`；也可 `bucket`+`key` 读业务文件。空 result 会附带日志与 `files[]` |
| 重跑 | `POST /api/tasks/:id/rerun`（新幂等键，按原清单与 inputs/files 再提交） |
| 上传 | `POST /api/files`（multipart 或 JSON）→ 分布式 FS `files/`；提交时可附带为 inputs |
| 预览 | `GET /api/files/raw?bucket=&key=` → 代理读回文件字节（对话里预览图/音/视频） |
| Neo | `POST /api/neo/chat`：`message` + 可选 `attachments[{bucket,key,mime,name,bytes}]`；会话默认 `cockpit`，走本机 `deps/neoagent/neo`。驾驶台支持语音输入（浏览器 STT）、朗读回复（TTS）、图/音/视频附件；Neo CLI 主链路仍是文本，附件以 FS 路径与元数据 enrich 进提示词 |
| 提交 | 普通任务转 `operate`；**GUI 在网关进程内跑**，入口页挂住约 5 分钟（`CLIENT_UI_HOLD_SEC`） |
| 界面 | 提交后右侧嵌入 `task.ui` 入口页；`local` 真窗仍在**工人船显示器**，驾驶台看的是入口说明页 |

UI 在 `apps/web`（`/console`），底栏 App 式分页：**总览**（uptime / KPI / 快捷入口 / 状态环图 / 排队运行趋势 / 存储）/ **任务**（统计筛选 + 搜索 + 分页卡片；结果/日志/业务文件可点开）/ **作业**（上传交接 + 提交）/ **Neo**（文本 + 语音输入/朗读 + 图音视频附件）。Chart.js 在 `apps/web/public/vendor/`。令牌仍用本机 `STARDUST_TOKEN`，经网关代理，浏览器不直连 stardust（也避开 CORS）。

### 当前界面（截图）

| 页 | 图 |
| --- | --- |
| 总览 | ![总览](images/cockpit/01-home.png) |
| 任务 | ![任务](images/cockpit/02-tasks.png) |
| 结果 | ![结果](images/cockpit/03-result.png) |
| 作业 | ![作业](images/cockpit/04-work.png) |
| Neo | ![Neo](images/cockpit/05-neo.png) |

冒烟：在作业页提交 `echo`，任务页点 **结果** 应看到 `ok`（例：`job_mxbnkfrc_1848bcd6`）。空结果会附带同任务日志与业务文件状态，不再只显示空白。

客户端连过去时：

1. 走宿主网络上的既有口：记录库、s3dfs、stardust、neo；**推荐经本网关聚合**（上表）。  
2. GUI：工人船按 [桌面程序怎么给人看见](gui.md) 起私有界面，手机只**连邮差**（WebRTC/页面链接），不把手机桌面当 VNC 源。  
3. 没有对得上的工人时，客户端仍只得到说明，不改派。

这与「承认本机」一致：手机也是一台宿主，但第一形态是**驾驶台**，不是又一台执行舱。

接入顺序建议：先把已有三端 GUI/后台做稳 → **Android/iOS 客户端连集群（本页驾驶台已可用）** → FreeBSD 工人冒烟 → 再视需要做移动端工人 / 原生壳。见 [后面要做的事](todo.md)。
