import Link from "next/link";
import styles from "./page.module.css";

const PILLARS = [
  { tag: "KVDB", title: "分布式记录库", desc: "三副本同步复制与条件原子写入，全链路 mTLS 双向认证。" },
  { tag: "S3DFS", title: "分布式对象存储", desc: "多副本内容寻址块存储，支持 SigV4 预签名交接与 SHA-256 校验。" },
  { tag: "TASK", title: "分布式隔离算力", desc: "Linux cgroup v2 硬资源隔离、双活调度、自动故障转移与 SSE 实时日志。" },
  { tag: "NEO", title: "Neo 值班智能体", desc: "原生接入四分部状态与系统白名单动作，自然语言巡检与排障。" },
];

export default function HomePage() {
  return (
    <main className={styles.landing}>
      <div className={styles.shell}>
        <div className={styles.badge}>
          <span className={styles.dot} />
          Matrix-OS · 分布式去中心化云操作系统
        </div>
        <h1 className={styles.title}>
          统一掌控分布式存储、算力与 AI 值班
        </h1>
        <p className={styles.lead}>
          无单点控制面、全链路双向 TLS、Linux cgroup v2 硬隔离与企业级 RBAC 审计。
          登录控制台即可一键派发命令、管理多节点工人与校验灾备快照。
        </p>
        <div className={styles.actions}>
          <Link className={styles.primary} href="/console" prefetch>
            进入控制台 →
          </Link>
          <Link className={styles.secondary} href="/neo" prefetch>
            Neo 工作台
          </Link>
          <Link className={styles.secondary} href="/login" prefetch>
            账号登录
          </Link>
        </div>

        <section className={styles.grid}>
          {PILLARS.map((item) => (
            <article key={item.tag} className={styles.card}>
              <span className={styles.tag}>{item.tag}</span>
              <h2>{item.title}</h2>
              <p>{item.desc}</p>
            </article>
          ))}
        </section>
      </div>
    </main>
  );
}
