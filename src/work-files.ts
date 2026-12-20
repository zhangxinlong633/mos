import type { FileRef } from "./task-record.ts";
import { presignS3Url, type S3Credentials } from "./s3-sign.ts";

function encodePathSegment(value: string): string {
  const encoded = encodeURIComponent(value);
  if (encoded === ".") return "%2E";
  if (encoded === "..") return "%2E%2E";
  return encoded;
}

export function objectUrl(apiBase: string, ref: FileRef): string {
  const base = apiBase.replace(/\/$/, "");
  const key = ref.key.split("/").map(encodePathSegment).join("/");
  return `${base}/${encodePathSegment(ref.bucket)}/${key}`;
}

function fileUrl(
  apiBase: string,
  ref: FileRef,
  method: "GET" | "PUT",
  credentials: S3Credentials | null | undefined,
  expiresSec?: number,
  now?: Date,
  namespace?: string,
): string {
  const url = objectUrl(apiBase, ref);
  if (!credentials) return url;
  return presignS3Url({
    method,
    url: new URL(url),
    credentials,
    expiresSec,
    now,
    ...(namespace ? { headers: { "x-s3dfs-namespace": namespace } } : {}),
  });
}

/** 任务环境：输入/输出都是 s3dfs URL，供沙箱内用网络读写（不经家目录）。 */
export function remoteFileEnv(input: {
  apiBase: string;
  namespace: string;
  inputs: FileRef[];
  files: FileRef[];
  credentials?: S3Credentials | null;
  expiresSec?: number;
  now?: Date;
}): Record<string, string> {
  const env: Record<string, string> = {
    MOS_NAMESPACE: input.namespace,
    MOS_S3: input.apiBase.replace(/\/$/, ""),
  };
  input.inputs.forEach((ref, i) => {
    env[`MOS_INPUT_${i}`] = fileUrl(input.apiBase, ref, "GET", input.credentials, input.expiresSec, input.now, input.namespace);
  });
  input.files.forEach((ref, i) => {
    env[`MOS_OUTPUT_${i}`] = fileUrl(input.apiBase, ref, "PUT", input.credentials, input.expiresSec, input.now, input.namespace);
  });
  return env;
}

export function localNames(inputCount: number, outputCount: number): { inputs: string[]; outputs: string[] } {
  return {
    inputs: Array.from({ length: inputCount }, (_, i) => `in-${i}`),
    outputs: Array.from({ length: outputCount }, (_, i) => `out-${i}`),
  };
}
