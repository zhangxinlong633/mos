/** 依赖分布式 S3DFS 的操作，先看文件业务是否就绪。 */

export function isS3dfsHealthy(body: unknown): boolean {
  return Boolean(body && typeof body === "object" && (body as { ok?: unknown }).ok === true);
}

export function s3dfsReadyMessage(ok: boolean): string {
  if (ok) return "分布式FS在正常服务。";
  return "分布式FS未就绪。依赖文件留下的提交和交接暂时不能做。";
}
