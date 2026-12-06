import type { UiTransport } from "../place.ts";

export type UiAttachment = {
  kind: UiTransport | "vnc";
  /** 给人打开的地址；本机会话可为空。 */
  url?: string;
  /** 人类可读说明。 */
  note: string;
  display?: string;
  rfbPort?: number;
};

export type GuiSession = {
  ui: UiAttachment;
  /** 结束时拆掉私有屏与流。 */
  stop: () => Promise<void>;
  /** 跑应用时要注入的环境（如 DISPLAY）。 */
  env: Record<string, string>;
};
