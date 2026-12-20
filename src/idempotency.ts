import { createHash } from "node:crypto";
import { resourceText, type Resources } from "./resources.ts";
import type { FileRef } from "./task-record.ts";

function refLine(ref: FileRef): string {
  return `${ref.bucket}/${ref.key}`;
}

/** 业务幂等键：显式优先；否则由程序名与输入/输出引用稳定算出。 */
export function businessIdempotencyKey(input: {
  program: string;
  explicit?: string;
  resources?: Resources;
  timeoutSec?: number;
  inputs?: FileRef[];
  files?: FileRef[];
}): string {
  const explicit = input.explicit?.trim();
  if (explicit) return explicit;
  const parts = [
    input.program,
    ...(input.resources ? [`resources:${resourceText(input.resources)}`] : []),
    ...(input.timeoutSec !== undefined ? [`timeoutSec:${input.timeoutSec}`] : []),
    ...(input.inputs ?? []).map(refLine),
    "->",
    ...(input.files ?? []).map(refLine),
  ];
  const digest = createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 16);
  return `${input.program}:${digest}`;
}
