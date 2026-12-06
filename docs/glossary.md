# 用语

| | |
| --- | --- |
| 读者 | 读其它文档时要对齐说法的人 |
| 本文回答 | Mos 文档里反复出现的词各指什么 |
| 效力 | 用语表。约束仍以 [CONSTRAINTS.md](../CONSTRAINTS.md) 为准 |

| 用语 | 含义 |
| --- | --- |
| Matrix-OS / Mos | Decentralized Distributed Operating System，分布式去中心化的 OS |
| 宿主 / 本地系统 | 已有的 Linux、macOS、Windows；Mos 站在它们上面 |
| 四项业务 | 分布式 KVDB、分布式 S3DFS、分布式任务处理、Neo Agent |
| 分布式 KVDB | dleveldb；业务记录，按键分散，写入要多数确认 |
| 分布式 S3DFS / 分布式 FS | s3dfs；按键值组织的分布式存储。路径是 item（键），指向一片已关闭的数据。面向慢货，不是 OLTP 热盘，也不走一切皆文件 |
| item / 键 | s3dfs 里的名字；可写成路径模样，语义是「指到哪一片数据」，不是传统目录树游走 |
| 热数据 | 提交路径上频繁改的块；留在宿主本地，或由该数据库自己的复制负责 |
| 慢货 | 关好再同步的文件、备份包、对象表；适合进 s3dfs |
| DTN | Delay/Disruption Tolerant Networking；长延迟断连下的 store-and-forward。若采用，停在宿主投递层，不是 Mos 内核。见 [深空与 DTN](dtn.md) |
| 接触窗口 | 两船（或船与中继）之间可投递的计划时段；窗口外只积累，窗口内再同步 |
| custody | 投递上「这一跳已持久收下」；在 Mos 合同里对齐为已关闭对象已落盘，不是半份文件 |
| 私有显示面 | 每任务一块虚拟屏或私有会话，程序只画在这里，再经 RDP/WebRTC/VNC 外送。见 [桌面程序怎么给人看见](gui.md) |
| XWayland | 在 Wayland 会话里跑 X11 客户端；Mos 的 Linux GUI 目标路径用它进私有笼，不分享宿主真桌面 |
| uiTransport | 桌面任务外送方式：`local` / `vnc` / `webrtc` / `rdp`。与节点 `gui` 能力匹配 |
| 分布式任务处理 | stardust；提交、工人领取、在宿主上 fork |
| Neo Agent | neoagent；人与本机业务对话，不掌管存储法定人数 |
| 命名空间 | 运维上把记录、文件、任务隔开的名字；Mos 默认 `mos` |
| 程序清单 | 提交用的 JSON：`name`、`command`、可选 `os`/`arch`/`runtime` |
| 工人 | 按自身系统和 CPU 领取对得上工作的节点进程 |
| 领取 | 工人主动拿活，不是中心调度器改派 |
| 不改派 | 系统和 CPU 对不上时说明并拒绝，不换到错误的系统硬跑 |
| 舰队 | 多机业务图像：统一下发、存储和记录，没有旗舰 |
| 旗舰 | 独占全集群脑子的一台中心控制机；Mos 不要这个 |
| 货物 | 要交接的已关闭文件 |
| 账 | 分布式 KVDB 里的业务记录 |
| 活 | 分布式任务处理里的工作 |
| 话 | Neo Agent 上的人机对话 |
| 副本数为 1 | 单节点常见配置；此时不能声称跨机多数仍在 |
| Wasm | 可选运行时；清单写 `runtime: wasm` 且节点 `WASM=1` 才开 |
