"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

export default function LoginPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ name, password }),
    });
    const body = await res.json().catch(() => ({})) as { error?: string };
    if (!res.ok) {
      setError(body.error || "登录失败");
      return;
    }
    router.push("/console");
  }

  return (
    <main style={{ maxWidth: 360, margin: "12vh auto", fontFamily: "sans-serif" }}>
      <h1>登录 Mos</h1>
      <form onSubmit={onSubmit}>
        <label>
          用户名
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="username" />
        </label>
        <label>
          密码
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </label>
        {error ? <p>{error}</p> : null}
        <button type="submit">登录</button>
      </form>
    </main>
  );
}
