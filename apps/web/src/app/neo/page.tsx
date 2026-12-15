import type { Metadata } from "next";
import NeoWorkbench from "./NeoWorkbench";
import "../console/console.css";

export const metadata: Metadata = {
  title: "Neo 工作台 · Mos",
  description: "Matrix-OS 的 Neo 工作台：会话、命令与代码开发",
};

export default function NeoPage() {
  return <NeoWorkbench />;
}
