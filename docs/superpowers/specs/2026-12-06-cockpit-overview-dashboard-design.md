# 驾驶台总览仪表盘

## 目标

总览页做成现代化 App 值班台：uptime、KPI、Chart.js 图（状态环图 + 趋势折线），并统一全局卡片/色板。

## 范围

- `/api/status`：`startedAt`、`uptimeSec`、可选 `load`、任务/上传摘要
- `clients/mobile`：Chart.js 本地 vendor；首屏卡片 + 双环图 + 排队/运行折线（localStorage 采样）
- 全局样式：更大圆角、层级、底栏与列表统一

## 非目标

- 不做服务端历史时序库 / WebSocket
- 不把 Chart.js 绑进 Bun 业务依赖

## 验收

- 总览可见 uptime、KPI、三块图、存储卡片
- 离线局域网可用（vendor 本地）
- 刷新/轮询时折线追加采样
