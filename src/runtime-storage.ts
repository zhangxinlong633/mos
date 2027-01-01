/**
 * S3DFS 程序包分发（Artifact）与程序状态持久化（State Hydrate / Checkpoint）模块：
 * - 程序包（artifact）：支持单文件/脚本/可执行文件、.tar.gz/.tgz、.zip；从 S3DFS 拉取、
 *   可选 SHA-256 校验、按内容哈希本地持久化缓存解压，供任意物理机零 Harbor 直接启动；
 * - 程序状态（state）：启动前自动从 S3DFS 恢复最新状态快照进 {STATE_DIR}，运行中按内容变更
 *   去重周期快照回存，停机/缩容/跨机迁移时最终落盘回写 S3DFS，业务只需像读写本地目录一样使用 $MOS_STATE_DIR。
 */
import { createHash } from "node:crypto";
import { chmod, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";

export type ArtifactSpec = {
  /** S3DFS 桶名，默认 files */
  bucket?: string;
  /** S3DFS 对象键，例如 apps/my-api-v1.tar.gz 或 apps/server.ts */
  key: string;
  /** 可选：期望的十六进制 SHA-256 校验和，不匹配直接拒绝执行 */
  sha256?: string;
  /** 若为单文件可执行程序，自动赋予 +x 权限 */
  executable?: boolean;
};

export type StateSpec = {
  /** S3DFS 桶名，默认 files */
  bucket?: string;
  /** S3DFS 状态快照对象键（默认自动按 .tar.gz 归档整个 {STATE_DIR}，或单文件模式） */
  key: string;
  /** 周期同步回存间隔（秒），默认 30；0 表示仅在启动恢复与停机时回存 */
  syncIntervalSec?: number;
};

export type S3StorageAdapter = {
  getBytes(bucket: string, key: string): Promise<Uint8Array | null>;
  putBytes(bucket: string, key: string, bytes: Uint8Array, contentType?: string): Promise<void>;
};

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function isTarArchive(key: string): boolean {
  return /\.(tar\.gz|tgz|tar)$/i.test(key);
}

function isZipArchive(key: string): boolean {
  return /\.zip$/i.test(key);
}

function safeBaseName(key: string): string {
  return path.basename(key).replace(/[^a-zA-Z0-9._-]/g, "_") || "artifact.bin";
}

/** 解压 tar.gz / tar / zip 到目标目录（拒绝路径穿越，使用系统 tar/unzip）。 */
async function extractArchive(archiveFile: string, destDir: string, archiveName: string): Promise<void> {
  await mkdir(destDir, { recursive: true });
  const cmd = isZipArchive(archiveName)
    ? ["unzip", "-oq", archiveFile, "-d", destDir]
    : ["tar", isTarArchive(archiveName) && /\.tar$/i.test(archiveName) ? "-xf" : "-xzf", archiveFile, "-C", destDir];
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) {
    throw new Error(`解压程序包 ${archiveName} 失败 (exitCode=${code}): ${stderr.trim().slice(0, 300)}`);
  }
}

/** 把整个状态目录打包为 tar.gz 字节流（空目录返回 null）。 */
async function packDirectoryTarGz(srcDir: string, tmpFile: string): Promise<Uint8Array | null> {
  let entries: string[];
  try {
    entries = await readdir(srcDir);
  } catch {
    return null;
  }
  if (entries.length === 0) return null;
  const proc = Bun.spawn(["tar", "-czf", tmpFile, "-C", srcDir, "."], { stdout: "pipe", stderr: "pipe" });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) {
    throw new Error(`打包状态目录失败 (exitCode=${code}): ${stderr.trim().slice(0, 300)}`);
  }
  try {
    return new Uint8Array(await Bun.file(tmpFile).arrayBuffer());
  } finally {
    await rm(tmpFile, { force: true }).catch(() => {});
  }
}

/**
 * 从 S3DFS 准备程序包到本地持久化缓存目录：
 * - 返回 { artifactDir, entryFile, sha256, cached }；
 * - 同 bucket/key/sha256 已缓存则直接复用，不重复下载解压。
 */
export async function prepareArtifactFromS3(
  spec: ArtifactSpec,
  cacheRoot: string,
  s3: S3StorageAdapter,
): Promise<{ artifactDir: string; entryFile: string; sha256: string; cached: boolean }> {
  const bucket = spec.bucket?.trim() || "files";
  const key = spec.key.trim();
  if (!key) throw new Error("artifact.key 不能为空");

  const keyHash = createHash("sha256")
    .update(`${bucket}/${key}#${spec.sha256?.trim().toLowerCase() ?? ""}`)
    .digest("hex")
    .slice(0, 20);
  const artifactDir = path.join(cacheRoot, keyHash);
  const markerFile = path.join(artifactDir, ".mos-artifact.json");

  // 缓存命中快速路径
  try {
    const marker = Bun.file(markerFile);
    if (await marker.exists()) {
      const meta = JSON.parse(await marker.text()) as { entryFile?: string; sha256?: string };
      if (meta.entryFile && meta.sha256 && (!spec.sha256 || meta.sha256 === spec.sha256.trim().toLowerCase())) {
        const st = await stat(artifactDir);
        if (st.isDirectory()) {
          return { artifactDir, entryFile: meta.entryFile, sha256: meta.sha256, cached: true };
        }
      }
    }
  } catch {
    // cache miss
  }

  const bytes = await s3.getBytes(bucket, key);
  if (!bytes || bytes.byteLength === 0) {
    throw new Error(`无法从 S3DFS 读取程序包 ${bucket}/${key}（不存在或为空）`);
  }
  const actualSha = sha256Hex(bytes);
  if (spec.sha256?.trim() && actualSha !== spec.sha256.trim().toLowerCase()) {
    throw new Error(`程序包 ${bucket}/${key} SHA-256 校验失败：期望 ${spec.sha256.trim()}，实际 ${actualSha}`);
  }

  await mkdir(cacheRoot, { recursive: true });
  const stageDir = `${artifactDir}.tmp.${process.pid}.${Date.now()}`;
  await mkdir(stageDir, { recursive: true });
  const fileName = safeBaseName(key);
  let entryFile: string;

  try {
    if (isTarArchive(key) || isZipArchive(key)) {
      const archivePath = path.join(cacheRoot, `${keyHash}.${fileName}.download`);
      await Bun.write(archivePath, bytes);
      try {
        await extractArchive(archivePath, stageDir, key);
      } finally {
        await rm(archivePath, { force: true }).catch(() => {});
      }
      entryFile = artifactDir;
    } else {
      const stagedFile = path.join(stageDir, fileName);
      await Bun.write(stagedFile, bytes);
      if (spec.executable) await chmod(stagedFile, 0o755);
      entryFile = path.join(artifactDir, fileName);
    }

    await Bun.write(path.join(stageDir, ".mos-artifact.json"), JSON.stringify({
      bucket,
      key,
      sha256: actualSha,
      entryFile,
      cachedAt: new Date().toISOString(),
    }));
    await rm(artifactDir, { recursive: true, force: true }).catch(() => {});
    await rename(stageDir, artifactDir);
    return { artifactDir, entryFile, sha256: actualSha, cached: false };
  } catch (err) {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

/**
 * 启动前从 S3DFS 恢复服务状态到本地 {STATE_DIR}：
 * - 若 S3DFS 尚未存在状态对象（首次启动），创建空目录返回 restored=false；
 * - 若状态键以 .tar.gz/.tgz/.tar/.zip 结尾，自动解压到 stateDir；否则还原为同名文件。
 */
export async function hydrateStateFromS3(
  spec: StateSpec,
  stateDir: string,
  s3: S3StorageAdapter,
): Promise<{ stateDir: string; restored: boolean; sha256: string | null }> {
  await mkdir(stateDir, { recursive: true });
  const bucket = spec.bucket?.trim() || "files";
  const key = spec.key.trim();
  if (!key) return { stateDir, restored: false, sha256: null };

  const bytes = await s3.getBytes(bucket, key).catch(() => null);
  if (!bytes || bytes.byteLength === 0) {
    return { stateDir, restored: false, sha256: null };
  }
  const digest = sha256Hex(bytes);

  if (isTarArchive(key) || isZipArchive(key)) {
    const tmpArchive = path.join(path.dirname(stateDir), `.hydrate-${process.pid}-${Date.now()}-${safeBaseName(key)}`);
    await Bun.write(tmpArchive, bytes);
    try {
      await extractArchive(tmpArchive, stateDir, key);
    } finally {
      await rm(tmpArchive, { force: true }).catch(() => {});
    }
  } else {
    await Bun.write(path.join(stateDir, safeBaseName(key)), bytes);
  }
  return { stateDir, restored: true, sha256: digest };
}

/**
 * 将本地 {STATE_DIR} 快照回存到 S3DFS：
 * - 对比 lastSha256 去重，内容无变化时跳过上传（零冗余写放大）；
 * - 返回 { uploaded, sha256, bytes }。
 */
export async function checkpointStateToS3(
  spec: StateSpec,
  stateDir: string,
  s3: S3StorageAdapter,
  lastSha256?: string | null,
): Promise<{ uploaded: boolean; sha256: string | null; bytes: number }> {
  const bucket = spec.bucket?.trim() || "files";
  const key = spec.key.trim();
  if (!key) return { uploaded: false, sha256: lastSha256 ?? null, bytes: 0 };

  let payload: Uint8Array | null = null;
  let contentType = "application/octet-stream";

  if (isTarArchive(key) || isZipArchive(key)) {
    const tmpTar = path.join(path.dirname(stateDir), `.ckpt-${process.pid}-${Date.now()}.tar.gz`);
    payload = await packDirectoryTarGz(stateDir, tmpTar);
    contentType = "application/gzip";
  } else {
    const singleFile = path.join(stateDir, safeBaseName(key));
    const f = Bun.file(singleFile);
    if (await f.exists()) {
      payload = new Uint8Array(await f.arrayBuffer());
    }
  }

  if (!payload || payload.byteLength === 0) {
    return { uploaded: false, sha256: lastSha256 ?? null, bytes: 0 };
  }

  // 对 tar.gz 用目录内文件稳定哈希判定变更（因为 tar 头含时间戳，直接算 tar 字节哈希会每次变化）
  const contentHash = isTarArchive(key) || isZipArchive(key)
    ? await hashDirectoryContents(stateDir)
    : sha256Hex(payload);
  if (lastSha256 && contentHash === lastSha256) {
    return { uploaded: false, sha256: contentHash, bytes: payload.byteLength };
  }

  await s3.putBytes(bucket, key, payload, contentType);
  return { uploaded: true, sha256: contentHash, bytes: payload.byteLength };
}

/** 计算目录内全部文件相对路径与内容的稳定 SHA-256，用于跳过无变化的周期状态上传。 */
async function hashDirectoryContents(dir: string): Promise<string> {
  const h = createHash("sha256");
  const walk = async (cur: string, relBase: string) => {
    const names = (await readdir(cur)).sort();
    for (const name of names) {
      const full = path.join(cur, name);
      const rel = relBase ? `${relBase}/${name}` : name;
      const st = await stat(full);
      if (st.isDirectory()) {
        h.update(`D:${rel}\n`);
        await walk(full, rel);
      } else if (st.isFile()) {
        h.update(`F:${rel}:${st.size}\n`);
        h.update(new Uint8Array(await Bun.file(full).arrayBuffer()));
      }
    }
  };
  await walk(dir, "");
  return h.digest("hex");
}
