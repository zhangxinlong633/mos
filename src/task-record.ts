/** 任务在分布式 KVDB 里留下的账：程序名与输入/输出对象键。 */

export type FileRef = { bucket: string; key: string };

export type TaskOutputs = {
  bucket: string;
  log: string;
  result: string;
};

export type TaskUi = {
  kind: string;
  url?: string;
  note: string;
  display?: string;
  rfbPort?: number;
};

export type TaskRecord = {
  id: string;
  program: string;
  namespace: string;
  node?: string;
  waiting?: boolean;
  inputs: FileRef[];
  /** 任务处理留下的日志与结果对象。 */
  outputs: TaskOutputs;
  /** 业务上交进分布式 S3DFS 的输出文件（已关闭的整份）。 */
  files: FileRef[];
  /** 桌面 GUI 入口（私有屏 / 本机会话）。 */
  ui?: TaskUi;
};

/** stardust 把日志和结果放在桶 stardust、键 ns/<namespace>/jobs/<id>/… */
export function jobOutputKeys(namespace: string, jobId: string): TaskOutputs {
  return {
    bucket: "stardust",
    log: `ns/${namespace}/jobs/${jobId}/log`,
    result: `ns/${namespace}/jobs/${jobId}/result`,
  };
}

export function buildTaskRecord(input: {
  id: string;
  program: string;
  namespace: string;
  node?: string;
  waiting?: boolean;
  inputs?: FileRef[];
  files?: FileRef[];
  outputs: TaskOutputs;
  ui?: TaskUi;
}): TaskRecord {
  return {
    id: input.id,
    program: input.program,
    namespace: input.namespace,
    ...(input.node ? { node: input.node } : {}),
    ...(input.waiting ? { waiting: true } : {}),
    inputs: input.inputs ?? [],
    files: input.files ?? [],
    outputs: input.outputs,
    ...(input.ui ? { ui: input.ui } : {}),
  };
}
