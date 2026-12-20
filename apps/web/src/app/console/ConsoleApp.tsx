"use client";

import { useEffect, useRef } from "react";
import { bootCockpit } from "@/cockpit/legacy-app";
import "./console.css";
import shellHtml from "./shell";

function loadChart(): Promise<void> {
  const w = window as unknown as { Chart?: unknown };
  if (w.Chart) return Promise.resolve();
  const existing = document.querySelector<HTMLScriptElement>('script[data-mos-chart]');
  if (existing) {
    return new Promise((resolve) => {
      existing.addEventListener("load", () => resolve(), { once: true });
      if (w.Chart) resolve();
    });
  }
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "/vendor/chart.umd.min.js";
    s.async = true;
    s.dataset.mosChart = "1";
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Chart.js 加载失败"));
    document.head.appendChild(s);
  });
}

export default function ConsoleApp() {
  const ready = useRef(false);

  useEffect(() => {
    if (ready.current) return;
    ready.current = true;
    // 并行：Chart 与 boot（boot 内图表在 Chart 未到时会跳过，状态请求不挡）
    void loadChart()
      .then(() => {
        // Chart 晚到时补画一帧总览图
        document.getElementById("btn-refresh")?.click();
      })
      .catch(() => {});
    void fetch("/api/status", { credentials: "include" }).then((res) => {
      if (res.status === 401) window.location.href = "/login";
    }).catch(() => {});
    bootCockpit();
  }, []);

  return (
    <div
      // 首期：沿用驾驶台 DOM + boot 逻辑，后续再拆成 React 组件。
      dangerouslySetInnerHTML={{ __html: shellHtml }}
    />
  );
}
