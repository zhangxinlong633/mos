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
          "radial-gradient(75% 55% at 15% -5%, rgba(56, 189, 248, 0.14), transparent 60%), " +
          "radial-gradient(60% 45% at 90% 5%, rgba(52, 211, 153, 0.08), transparent 55%), #080c12",
        color: "#f1f5f9",
        fontFamily: '"Inter", "SF Pro Text", "PingFang SC", system-ui, sans-serif',
      }}
    >
      <section
        style={{
          width: "100%",
          maxWidth: 400,
          background: "#111824",
          border: "1px solid rgba(255,255,255,0.09)",
          borderRadius: 16,
          padding: "2rem 1.8rem",
          boxShadow: "0 24px 60px rgba(0, 0, 0, 0.45)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.65rem", marginBottom: "1.35rem" }}>
          <span
            style={{
              width: 34,
              height: 34,
              borderRadius: 10,
              background: "linear-gradient(135deg, #38bdf8, #34d399)",
              color: "#061018",
              fontWeight: 800,
              display: "grid",
              placeItems: "center",
              fontSize: "1rem",
            }}
          >
            M
          </span>
          <div>
            <h1 style={{ margin: 0, fontSize: "1.22rem", fontWeight: 700, letterSpacing: "-0.015em" }}>
              Matrix-OS 控制台
            </h1>
            <p style={{ margin: "0.15rem 0 0", fontSize: "0.8rem", color: "#7c8ba1" }}>
              登录以管理分布式节点、存储与作业
            </p>
          </div>
        </div>

        <form onSubmit={onSubmit} style={{ display: "grid", gap: "1rem" }}>
          <label style={{ display: "grid", gap: "0.38rem", fontSize: "0.82rem", color: "#cbd5e1" }}>
            <span>用户名</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="username"
              autoFocus
              disabled={busy}
              placeholder="输入账号名称"
              style={{
                width: "100%",
                padding: "0.68rem 0.85rem",
                borderRadius: 10,
                border: "1px solid rgba(255,255,255,0.14)",
                background: "#0b1018",
                color: "#f1f5f9",
                fontSize: "0.92rem",
                outline: "none",
              }}
            />
          </label>

          <label style={{ display: "grid", gap: "0.38rem", fontSize: "0.82rem", color: "#cbd5e1" }}>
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
                padding: "0.68rem 0.85rem",
                borderRadius: 10,
                border: "1px solid rgba(255,255,255,0.14)",
                background: "#0b1018",
                color: "#f1f5f9",
                fontSize: "0.92rem",
                outline: "none",
              }}
            />
          </label>

          {error ? (
            <div
              role="alert"
              style={{
                padding: "0.65rem 0.82rem",
                borderRadius: 10,
                background: "rgba(251, 113, 133, 0.12)",
                border: "1px solid rgba(251, 113, 133, 0.35)",
                color: "#fda4af",
                fontSize: "0.82rem",
              }}
            >
              {error}
            </div>
          ) : null}

          <button
            type="submit"
            disabled={busy}
            style={{
              marginTop: "0.2rem",
              width: "100%",
              padding: "0.75rem 1rem",
              borderRadius: 10,
              border: "none",
              background: busy ? "#24698c" : "#38bdf8",
              color: "#051018",
              fontWeight: 700,
              fontSize: "0.92rem",
              cursor: busy ? "not-allowed" : "pointer",
            }}
          >
            {busy ? "正在验证身份…" : "登录控制台"}
          </button>
        </form>
      </section>
    </main>
  );
}
