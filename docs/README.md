# 文档

Matrix-OS，简写 Mos。它是 Decentralized Distributed Operating System，中文叫分布式去中心化的 OS。用法和四项业务在仓库根的 [README.md](../README.md)。

| 文档 | 回答的问题 |
| --- | --- |
| [约束](../CONSTRAINTS.md) | 哪些规则不能破 |
| [定位与杀手级应用](vision.md) | Mos 和 K8s 的核心取舍、平台与业务边界、三大杀手级场景与落地路径 |
| [能做什么](scope.md) | 程序交上来以后，哪些场景成立，哪些做不到 |
| [一件事怎样走完](architecture.md) | 四项业务在一次提交里怎样接力 |
| [热数据和慢货放哪](storage.md) | 本机盘、s3dfs、dleveldb 怎么分；路径是 item，不是一切皆文件 |
| [桌面程序怎么给人看见](gui.md) | 私有显示面；例程 dialog/notify/page/webrtc/vnc；三端能力与缺口 |
| [其他宿主](hosts.md) | FreeBSD / Android / iOS 等：后台与 GUI 能否接；Next 控制台与截图 |
| [去中心化](decentralized.md) | 四个部分怎样分摊，一台机器没了还剩下什么 |
| [故障时还剩什么](failure.md) | 慢、死、副本不够、对不上系统时怎样说 |
| [命名空间](namespace.md) | 记录、文件和任务怎样按业务分开。Mos 的默认名字是 `mos` |
| [提交合同](contract.md) | 程序清单和将来的 AI 工作单必须写清什么 |
| [日常运维](ops.md) | 安装、拉起、查看时常用什么，不要越哪条界 |
| [用语](glossary.md) | 文档里反复出现的词各指什么 |
| [先前的系统](prior.md) | Unix、Linux、文件系统、Kubernetes 和 AIOS 各自停在哪一层 |
| [和其他系统对照](compare.md) | 和 Plan 9、K8s、调度器、AIOS 比，取什么不取什么 |
| [舰队](fleet.md) | 全球统一下发、存储和记录，怎样不靠一艘旗舰 |
| [千机飞船调度评估与仿真](starship-scale.md) | 调度成熟度评估、业务适用边界、千机瓶颈与 3,000 台异构飞船实测仿真 |
| [深空与 DTN](dtn.md) | 长延迟断连时 DTN 停哪一层；现在只预留哪些语义 |
| [适合我们的思想](ideas.md) | 分布式操作系统、Plan 9 和主流里哪些适合 Mos |
| [公开资料里的边界](survey.md) | 论文和现行文档里，这些系统各自写成了什么 |
| [三个方向](directions.md) | 测试、业务、实干各自往哪走 |
| [AI 视角](ai.md) | 一次对话怎样才算和记录、文件、任务对上 |
| [还缺什么](gaps.md) | 现在已经接上什么，哪几块还是空的 |
| [后面要做的事](todo.md) | 三个方向里还没有做完的事 |
| [平台短板（从近到远）](platform-gaps.md) | 作为分布式操作系统，平台本身还差什么，先做哪件，做到什么算完 |
| [上线前](launch.md) | 任务与存储一起用，上线前 P0/P1、统一值班与多机项 |
