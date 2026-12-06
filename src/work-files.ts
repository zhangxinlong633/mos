import type { FileRef } from "./task-record.ts";

export function objectUrl(apiBase: string, ref: FileRef): string {
  const base = apiBase.replace(/\/$/, "");
  const key = ref.key.split("/").map(encodeURIComponent).join("/");
  return `${base}/${encodeURIComponent(ref.bucket)}/${key}`;
}

/** 任务环境：输入/输出都是 s3dfs URL，供沙箱内用网络读写（不经家目录）。 */
export function remoteFileEnv(input: {
  apiBase: string;
  namespace: string;
  inputs: FileRef[];
  files: FileRef[];
}): Record<string, string> {
  const env: Record<string, string> = {
    MOS_NAMESPACE: input.namespace,
    MOS_S3: input.apiBase.replace(/\/$/, ""),
  };
  input.inputs.forEach((ref, i) => {
    env[`MOS_INPUT_${i}`] = objectUrl(input.apiBase, ref);
  });
  input.files.forEach((ref, i) => {
    env[`MOS_OUTPUT_${i}`] = objectUrl(input.apiBase, ref);
  });
  return env;
}

export function localNames(inputCount: number, outputCount: number): { inputs: string[]; outputs: string[] } {
  return {
    inputs: Array.from({ length: inputCount }, (_, i) => `in-${i}`),
    outputs: Array.from({ length: outputCount }, (_, i) => `out-${i}`),
  };
}
