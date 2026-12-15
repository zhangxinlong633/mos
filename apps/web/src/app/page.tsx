import Link from "next/link";
import Script from "next/script";
import styles from "./page.module.css";

export default function HomePage() {
  return (
    <main className={styles.landing}>
      {/* 首页先预热控制台图表脚本，点进去少等一轮 */}
      <Script src="/vendor/chart.umd.min.js" strategy="lazyOnload" />
      <p className={styles.eyebrow}>Matrix-OS · Mos</p>
      <h1>分布式去中心化的 OS</h1>
      <p className={styles.lead}>
        记录在分布式 KVDB，文件在分布式 FS，活在分布式任务，话在 Neo。
        Web 站与控制台一体；业务仍由本机四分部承接。
      </p>
      <div className={styles.actions}>
        <Link className={styles.primary} href="/neo" prefetch>
          Neo 工作台
        </Link>
        <Link className={styles.secondary} href="/console" prefetch>
          驾驶台
        </Link>
        <a className={styles.secondary} href="https://github.com/zhangxinlong633/mos" target="_blank" rel="noreferrer">
          仓库
        </a>
      </div>
    </main>
  );
}
