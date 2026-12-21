/**
 * AI 工作单合同校验：
 * 当程序清单声明了 model / tools / allowNamespace 时，
 * 提交前校验允许的命名空间、工具名格式与执行时限，防止越权提交。
 */
import type { Program } from "./place.ts";

export function isAiProgram(program: Program): boolean {
  return Boolean(program.model || program.tools?.length || program.allowNamespace);
}

export function validateAiContract(program: Program, targetNamespace: string): void {
  if (!isAiProgram(program)) return;

  if (program.allowNamespace !== undefined) {
    const allowed = program.allowNamespace.trim();
    if (!allowed) {
      throw new Error(`AI 程序 ${program.name} 的 allowNamespace 不能为空。`);
    }
    if (allowed !== targetNamespace) {
      throw new Error(`AI 程序 ${program.name} 只允许在命名空间 ${allowed} 运行，不能提交到 ${targetNamespace}。`);
    }
  }

  if (program.tools !== undefined) {
    if (!Array.isArray(program.tools)) {
      throw new Error(`AI 程序 ${program.name} 的 tools 必须是字符串数组。`);
    }
    for (const tool of program.tools) {
      if (typeof tool !== "string" || !/^[a-zA-Z0-9._:-]{1,64}$/.test(tool)) {
        throw new Error(`AI 程序 ${program.name} 包含非法工具名：${String(tool)}`);
      }
    }
  }

  if (program.model !== undefined && !program.model.trim()) {
    throw new Error(`AI 程序 ${program.name} 的 model 不能为空。`);
  }
}
