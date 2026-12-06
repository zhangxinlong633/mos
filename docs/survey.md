# 公开资料里的边界

| | |
| --- | --- |
| 读者 | 要对照原始论文和现行文档，看 Mos 该吸收什么的人 |
| 本文回答 | 分布式操作系统、Plan 9、近十年的存储与调度、以及 AIOS，各自写成了什么，停在哪里 |
| 效力 | 带出处的记录。业务图像见 [舰队](fleet.md)，取舍摘要见 [适合我们的思想](ideas.md)，对照表见 [和其他系统对照](compare.md)，还没做的见 [后面要做的事](todo.md) |

Matrix-OS，简写 Mos。它是 Decentralized Distributed Operating System。下面只记公开文本里能核对的说法，再写这些说法对 Mos 意味着什么。Mos 承认 Linux、macOS、Windows 已经把一台机器做成了，不过份改动这一层。

## 分布式操作系统被定义成什么

Tanenbaum 与 van Renesse 在 1985 年的综述里把分布式操作系统和数据库、银行一类分布式应用分开。他们写：分布式操作系统在用户看来像一台普通的集中式计算机。关键概念是透明。使用多台处理器这件事，对用户应当看不见。用户看到的是一台虚拟的单处理机，而不是一群分开的机器。他们举出的集中式系统包括 CP/M、MS-DOS 和 UNIX。[Distributed Operating Systems, Computing Surveys, 1985](https://www.cs.swarthmore.edu/~newhall/readings/p419-tanenbaum.pdf)

后来的教材把透明拆开，并注明类型来自 ISO 1995 的提法。访问透明隐藏数据表示和访问方式的差别。位置透明让人看不出资源在哪一台机器，名字里不编码地点。迁移透明是资源搬走之后仍用原来的名字。重定位透明更强，资源正在被使用时也能搬走。复制透明隐藏一份资源有多份副本，因此通常也要位置透明。并发透明让同时使用同一资源的人各自看不到对方，资源仍保持一致。故障透明隐藏故障，让人仍能把工作做完。教材同时写明，故障透明很难，因为一台死掉的机器和一台极慢的机器常常分不清。[Distributed Systems: Principles and Paradigms, Tanenbaum and van Steen](https://research.iaun.ac.ir/pd/rastegariold/pdfs/HomeWork_6086.pdf)

这对 Mos 的含义是：书里的最高目标是「看起来像一台计算机」。Mos 只取其中能核对的部分。复制和并发要能在命名空间里查到。故障要被说出来，而不是伪装成还在同一台机器上。正在跑的进程不搬迁。位置不做到让人完全不知道船的名字，因为系统和 CPU 对不上时必须说明。

## Amoeba、Sprite、Locus、MOSIX

Amoeba 的作者写过，UNIX 是很好的操作系统，但不是分布式的，也不是按分布式设计的。他们不相信，如果决定做一个带 UNIX 接口的分布式系统，还能做出同样平衡的设计。他们仍提供 UNIX 仿真库，让已有工具能跑，但不做二进制兼容，以免设计被旧接口拖住。[Amoeba: a distributed operating system for the 1990s, IEEE Computer, 1990](https://ir.cwi.nl/pub/5763/5763.pdf)

Douglis 等人 1991 年比较 Amoeba 和 Sprite。两边目标相近，分歧在两处哲学：强调分布式计算模型，还是传统 UNIX 应用；计算放在工作站上，还是终端加共享处理器池。Sprite 用进程迁移分享算力，Amoeba 用集中式服务器分配处理器。Sprite 的文件性能来自客户端缓存，Amoeba 只在服务器上缓存文件。[A Comparison of Two Distributed Operating Systems, Computing Systems, 1991](https://www.usenix.org/legacy/publications/compsystems/1991/fall_douglis.pdf)

Locus 做成过产品。它提供对远程资源的透明访问、复制文件和进程迁移，后来以 Transparent Computing Facility 的名字移植到 IBM 的 AIX。迁移功能强，代价是大量修改内核。[Process migration, ACM Computing Surveys](https://dl.acm.org/doi/10.1145/367701.367728)

MOSIX 从 1981 年做到 1990 年代。目标包括动态进程迁移、每个节点完全自治、完全去中心的控制、单一系统映像、动态配置和可扩展。负载均衡靠迁移进程。单一系统映像让人像面对一台 UNIX 机器。同一篇综述也写明，建在单一系统映像之上的迁移看起来简单，复杂度被推到映像本身里；后来的经验是，完整的单一系统映像有损可维护性。[同上，MOSIX 一节](https://dl.acm.org/doi/10.1145/367701.367728)

适合 Mos 的是：UNIX 接口不是分布式设计的起点；每个节点可以自治；算力按池来领，而不是假装还在原来的进程里。不适合现在就做的是：为了单一系统映像去改 Linux、macOS、Windows 的内核，或把正在跑的进程迁走。

## Plan 9

Plan 9 的设计说明写了三条原则。资源像层次文件系统里的文件那样命名和访问。访问这些资源用标准协议 9P。不同服务给出的层次，被接成一个私有的文件名字空间。一套大的安装里有多台计算机，各自提供一类服务。系统不是靠定制硬件，而是靠定制人对系统的看法：给公开资源起本地的、私人的名字。[Plan 9 from Bell Labs, Computing Systems, 1995](https://www.usenix.org/legacy/publications/compsystems/1995/sum_pike.pdf)

名字空间那篇论文写得更直。基础是两件事：每个进程有自己的名字空间，以及一个面向消息的简单文件系统协议。CPU 服务器和终端的内核仍是传统结构，一份编译好的映像里有资源管理、进程、虚存和输入输出。文件服务器是另一台机器，文件系统并不编译进终端内核，但名字空间作为每个进程的属性仍由本地管理。系统较小的原因之一是它不遵守外部接口，尤其不与 Unix 兼容。每个资源，本地或远程，都表现为一个层次文件系统。用户或进程把自己需要的资源接成私有的名字空间。论文写明，这并不表示它们都是磁盘上的永久文件，只表示接口是按文件来的：在树上找、按名挂上、用读和写访问内容。[The Use of Name Spaces in Plan 9](https://9p.io/sys/doc/names.html)

`cpu` 命令把本地终端连到远程 CPU 服务器。它在服务器上启动一个壳，并把本地设备文件排进服务器上的 `/dev`。效果是在更快、更靠近文件服务器的机器上得到一个壳，名字空间仍类似本地。本地的图形、控制台等设备在远端仍可见。这和 `rlogin` 不同，`rlogin` 不重建本地名字空间。也和 NFS 不同，NFS 可以让一部分名字看起来一样，但做不到同时使用本地设备、远程文件和远程 CPU。[Plan 9 from Bell Labs, 1995，cpu 一节](https://www.usenix.org/legacy/publications/compsystems/1995/sum_pike.pdf)

Plan 9 自己的部署图像仍有中心：CPU 和文件服务器放在中心，快网络把它们连起来，慢网络延伸到当终端的工作站。[The Use of Name Spaces in Plan 9，摘要](https://9p.io/sys/doc/names.html)

适合 Mos 的是私有名字空间、把要跨机器的资源接进同一种访问方式、以及把命令送到另一台机器时仍带着自己的视图。Mos 的命名空间 `mos` 现在只是集群上的一格，还不是每个进程临时拼出来的视图。不拿来的是用 9P 换掉本地系统的全部接口，也不把文件服务器放成唯一的中心。

## 近十年的文件系统

HDFS 把名字空间和数据拆开。名字空间由专用的 name-node 放在内存里，数据在 data-node 上。客户端先问 name-node 要位置，再直接和 data-node 传数据。这样做是为了扩展：元数据操作快，数据传输慢，不要都挤在一台 NFS 式的服务器上。代价也写明了：单个 name-node 要在内存里放下整个名字空间，这限制了文件数量，也是单点故障，打开和关闭很多文件时还会成为瓶颈。[HDFS scalability: the limits to growth, ;login:, 2010](https://www.usenix.org/legacy/publications/login/2010-04/openpdfs/shvachko.pdf)

Ceph 从 2005 年前后针对这个限制来做。目标写的是规模、性能和可靠，到数百 PB。数据和元数据解开。元数据可以由一群元数据服务器用动态子树划分来管。数据落在对象存储上，客户端按可计算的位置直接访问设备，而不是查一张每文件的块表。CRUSH 用集群的紧凑层级图和放置策略，把对象映射到一列设备。任何一方都能自己算出对象在哪。图只在设备增减时才变。副本可以按故障域分开。[Ceph: A Scalable, High-Performance Distributed File System, OSDI 2006](https://ceph.com/assets/pdfs/weil-ceph-osdi06.pdf)；[CRUSH, SC 2006](https://ceph.com/assets/pdfs/weil-crush-sc06.pdf)

这些系统把「字节放在很多机器上」做成了。它们没有把任务领取、业务记录和人的对话收进去。HDFS 的教训是：一个放进内存的全局名字会成为规模和故障的上限。Ceph 的教训是：位置可以算出来，不必每份数据都问一台目录。Mos 的分布式 S3DFS 走对象和副本，业务记录另放分布式 KVDB，就是不要把账和货物合成一个会胀满的全局目录。

## 调度和所谓的数据中心操作系统

Kubernetes 官方架构写明：集群由控制面和一组跑容器的节点组成。控制面组件对集群做全局决定，例如调度，并响应集群事件。`kube-apiserver` 是控制面的前端，可以水平增加实例。etcd 是一致且高可用的键值存储，用作集群全部数据的后备存储。调度器为还没有节点的 Pod 选一台机器，考虑资源、约束、亲和、数据局部性和期限。[Cluster Architecture](https://kubernetes.io/docs/concepts/architecture/)

较早的设计说明写得更直：运行中的集群包含节点上的 kubelet 和控制面。全部持久的集群状态存在 etcd 里。API 服务器是集群的网关，集群外的客户必须能访问它，节点和容器则不必。Kubernetes 不能没有这套 API 机器。执行的默认单位是隔离的应用容器，而不是进程和传统操作系统软件包。容器既互相隔离，也和所在主机遇离，以便把应用管理和底层机器管理拆开。[Kubernetes architecture design proposal](https://github.com/kubernetes/design-proposals-archive/blob/main/architecture/architecture.md)

官方也写了它不是什么。它不是传统的、包办一切的平台。它不提供也不强制一种配置语言。它不提供也不采纳一整套机器配置、维护、管理或自愈系统。它也不是按「先做 A 再做 B」来编排的系统。它用一组独立的控制过程，把当前状态持续推向给出的期望状态。文中写到，集中控制也不是必需的。[Kubernetes overview](https://kubernetes.io/docs/concepts/overview/)

CNCF 词汇把它称作在分布式系统上管理应用的「数据中心操作系统」。这是类比，不是说它取代了节点上的操作系统。[CNCF glossary](https://glossary.cncf.io/kubernetes/)

Slurm 的联邦调度是另一种统一下发。一个联邦里的作业得到全联邦唯一的作业号。作业提交到本地集群，再复制到其他成员。每个集群按自己的策略独立尝试调度，并与最初提交的那个集群协调，避免两处同时分配。某一处开始跑之后，其他副本被撤销。文档写明这不是高吞吐场景，一天超过约五万个作业就应减少参与的集群。源集群停了，远程的兄弟作业有单独的处理。[Slurm Federated Scheduling Guide](https://slurm.schedmd.com/federation.html)

GA4GH 的任务执行服务 TES 用一个 HTTP 接口描述并提交批任务，后端可以是 Slurm、Grid Engine、Kubernetes、AWS Batch 或 Azure Batch。它的目的是把基础设施从用户面前拿开，并支持计算靠近数据、以及在多云之间分载。它仍是包在现有调度器外面的一层，不是这些调度器共用的一个操作系统。[TES API, 2025](https://pmc.ncbi.nlm.nih.gov/articles/PMC12336797/)

Globus Compute 把函数提交到端点。端点可以用 Parsl 去接 Slurm、PBS、Kubernetes 或云。换一台机器跑，通常是换端点编号。计算资源的配置和应用分开。[Globus workflows, 2026](https://gregpauloski.com/publications/chard2026workflows.pdf)

适合 Mos 的是：作业有跨集群仍能对上的编号；同一件工作不要两处同时跑成两份；批任务和容器编排不是同一件事，不要用一种接口假装覆盖全部。不适合的是把 etcd 里的一份期望状态当成全部业务的账。Mos 的账在分布式 KVDB，货物在分布式 S3DFS，领取发生在对得上的工人上。

## AIOS

Rutgers 的 AIOS 论文把问题定在大模型代理的资源管理。现有框架让代理直接碰模型和工具，没有调度时，一个代理可以占住模型，其他代理等待。并发时，提示被装进 GPU，直到显存出错再重试。论文提出把模型、记忆、存储和工具从代理应用里隔进一个内核，由系统调用进入。调度器把各模块的队列集中管起来，用先来先服务或时间片。记忆默认在内存，快满时按 LRU-K 换到磁盘。存储用本地文件和向量库。实验环境是有限的 GPU，一次处理的粒度是系统调用。论文报告在多种代理框架上最高约 2.1 倍的服务速度。论文 2024 年 3 月公布，2025 年被 COLM 接收。[AIOS: LLM Agent Operating System, arXiv:2403.16971](https://arxiv.org/html/2403.16971)

这是代理运行时的内核，不是许多机器上的操作系统。它集中队列，是为了别让一个代理占住模型。它不管 Linux 或 Windows 上的进程要不要换一种 CPU，也不把写完的文件按副本交到另一台机器。适合 Mos 的是：模型和工具不能由应用无限制直接占住，一次工作要有时限和访问范围。不适合的是把模型放进 Mos 的内核，或把对话记忆只放在某一台的内存和本地盘里。

## 对 Mos 的收束

公开资料里反复出现的进步是：把名字和数据拆开，让位置可以算或可以按名接上，让一处失败不影响其余副本，让同一次工作不要变成两份。反复没有做成的是：在不改掉已有本地系统的前提下，让记录、文件、执行和对话仍是一件业务。

Mos 停在这个空档里。本地系统保持原样。命名空间 `mos` 是现在这一格私有视图，还不是 Plan 9 那种每个进程现拼的名字空间。任务由对得上的工人领取，不迁移进程，也不经过单独一艘旗舰上的 etcd。文件走对象和副本，记录另册。Neo Agent 要说的话，必须能在这两册里对上。这些还没在多艘船上跑过的部分，记在 [后面要做的事](todo.md)。
