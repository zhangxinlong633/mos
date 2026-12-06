/** 任务在分布式 KVDB 里留下的账：程序名与输入/输出对象键。 */

export type FileRef = { bucket: string; key: string };

export type TaskOutputs = {
  bucket: string;
  log: string;
  result: string;
};

export type TaskRecord = {
  id: string;
  program: string;
  namespace: string;
  node?: string;
  waiting?: boolean;
  inputs: FileRef[];
  outputs: TaskOutputs;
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
  outputs: TaskOutputs;
}): TaskRecord {
  return {
    id: input.id,
    program: input.program,
    namespace: input.namespace,
    ...(input.node ? { node: input.node } : {}),
    ...(input.waiting ? { waiting: true } : {}),
    inputs: input.inputs ?? [],
    outputs: input.outputs,
  };
}
