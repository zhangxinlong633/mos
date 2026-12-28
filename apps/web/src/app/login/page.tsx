"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

export default function LoginPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void fetch("/api/me", { credentials: "include" })
      .then((res) => {
        if (res.ok) router.replace("/console");
      })
      .catch(() => {});
  }, [router]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError("");
    const trimmed = name.trim();
    if (!trimmed || !password) {
      setError("请输入用户名和密码");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ name: trimmed, password }),
      });
      const body = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) {
        setError(body.error || (res.status === 429 ? "尝试次数过多，请稍后再试" : "登录失败"));
        return;
      }
      router.replace("/console");
    } catch {
      setError("无法连接网关，请检查网络或服务状态");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main
      style={{
        minHeight: "100dvh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "1.5rem",
        background:
          "radial-gradient(90% 60% at 15% -10%, rgba(74, 163, 245, 0.16), transparent 55%), " +
          "radial-gradient(80% 50% at 95% 0%, rgba(62, 207, 142, 0.10), transparent 50%), #0b1016",
        color: "#eef3f8",
        fontFamily: '"SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Segoe UI", sans-serif',
      }}
    >
      <section
        style={{
          width: "100%",
          maxWidth: 400,
          background: "#151d27",
          border: "1px solid #243140",
          borderRadius: 18,
          padding: "2rem 1.75rem",
          boxShadow: "0 18px 48px rgba(0, 0, 0, 0.36)",
        }}
      >
        <div style={{ marginBottom: "1.5rem" }}>
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "0.45rem",
              fontSize: "0.78rem",
              color: "#4aa3f5",
              background: "rgba(74, 163, 245, 0.14)",
              border: "1px solid rgba(74, 163, 245, 0.28)",
              padding: "0.2rem 0.65rem",
              borderRadius: 999,
              marginBottom: "0.85rem",
              fontWeight: 600,
            }}
          >
            Matrix-OS
          </div>
          <h1 style={{ margin: 0, fontSize: "1.4rem", fontWeight: 700, letterSpacing: "-0.01em" }}>
            登录 Mos 控制台
          </h1>
          <p style={{ margin: "0.4rem 0 0", fontSize: "0.86rem", color: "#8b9aab" }}>
            使用集群账号登录以管理任务、存储与节点。
          </p>
        </div>

        <form onSubmit={onSubmit} style={{ display: "grid", gap: "1rem" }}>
          <label style={{ display: "grid", gap: "0.4rem", fontSize: "0.85rem", color: "#c9d6e4" }}>
            <span>用户名</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="username"
              autoFocus
              disabled={busy}
              placeholder="例如 admin"
              style={{
                width: "100%",
                padding: "0.7rem 0.85rem",
                borderRadius: 12,
                border: "1px solid #2a394b",
                background: "#0f161f",
                color: "#eef3f8",
                fontSize: "0.95rem",
                outline: "none",
              }}
            />
          </label>

          <label style={{ display: "grid", gap: "0.4rem", fontSize: "0.85rem", color: "#c9d6e4" }}>
            <span>密码</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              disabled={busy}
              placeholder="输入登录密码"
              style={{
                width: "100%",
                padding: "0.7rem 0.85rem",
                borderRadius: 12,
                border: "1px solid #2a394b",
                background: "#0f161f",
                color: "#eef3f8",
                fontSize: "0.95rem",
                outline: "none",
              }}
            />
          </label>

          {error ? (
            <div
              role="alert"
              style={{
                padding: "0.65rem 0.85rem",
                borderRadius: 10,
                background: "rgba(240, 113, 120, 0.14)",
                border: "1px solid rgba(240, 113, 120, 0.35)",
                color: "#f7a3a8",
                fontSize: "0.85rem",
                lineHeight: 1.45,
              }}
            >
              {error}
            </div>
          ) : null}

          <button
            type="submit"
            disabled={busy}
            style={{
              marginTop: "0.25rem",
              width: "100%",
              padding: "0.78rem 1rem",
              borderRadius: 12,
              border: "none",
              background: busy ? "#2e5f8f" : "#4aa3f5",
              color: "#081018",
              fontWeight: 700,
              fontSize: "0.95rem",
              cursor: busy ? "not-allowed" : "pointer",
            }}
          >
            {busy ? "正在验证…" : "登录"}
          </button>
        </form>
      </section>
    </main>
  );
}
