import { expect, test } from "bun:test";
import { handleS3, type S3Backend } from "../deps/s3dfs/apps/api/src/s3/handle.ts";
import { MultipartUploads } from "../deps/s3dfs/apps/api/src/s3/multipart.ts";
import { remoteFileEnv } from "./work-files.ts";

class MemoryBackend implements S3Backend {
  objects = new Map<string, Buffer>();
  async createBucket(): Promise<void> {}
  async bucketExists(): Promise<boolean> { return true; }
  async deleteBucket(): Promise<"ok" | "missing" | "notempty"> { return "ok"; }
  async listBuckets() { return []; }
  async list() { return { truncated: false, objects: [], prefixes: [] as string[] }; }
  async put(bucket: string, key: string, value: Buffer): Promise<void> {
    this.objects.set(`${bucket}/${key}`, Buffer.from(value));
  }
  async head(bucket: string, key: string) {
    const value = this.objects.get(`${bucket}/${key}`);
    return value ? { size: value.length, crc: 0, mtimeMs: 1, compressType: "none" as const } : null;
  }
  async get(bucket: string, key: string) {
    const meta = await this.head(bucket, key);
    const value = this.objects.get(`${bucket}/${key}`);
    return meta && value ? { ...meta, value } : null;
  }
  async getRange() { return null; }
  async delete(bucket: string, key: string): Promise<boolean> {
    return this.objects.delete(`${bucket}/${key}`);
  }
}

test("配了 S3 密钥后，任务只能写声明过的输出键", async () => {
  const backend = new MemoryBackend();
  const env = remoteFileEnv({
    apiBase: "http://127.0.0.1:9000",
    namespace: "mos",
    inputs: [],
    files: [{ bucket: "files", key: "out.txt" }],
    credentials: { accessKey: "AKID", secretKey: "secret", region: "us-east-1" },
  });
  const declared = new URL(env.MOS_OUTPUT_0!);
  const put = (path: string) => {
    const url = new URL(path, "http://127.0.0.1:9000");
    return handleS3({
      method: "PUT",
      path: url.pathname,
      query: url.searchParams,
      headers: { host: "127.0.0.1:9000", "x-s3dfs-namespace": "mos" },
      body: Buffer.from("cargo"),
      host: "127.0.0.1:9000",
    }, backend, new MultipartUploads(), { credentials: { accessKeyId: "AKID", secretAccessKey: "secret" } });
  };
  expect((await put(`${declared.pathname}${declared.search}`)).status).toBe(200);
  expect((await put(`/files/secret.txt${declared.search}`)).status).toBe(403);
  expect((await put("/files/out.txt")).status).toBe(403);
  expect([...backend.objects.keys()]).toEqual(["files/mos/out.txt"]);
});
