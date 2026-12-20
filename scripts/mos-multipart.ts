/**
 * 大文件分块上传。中断后用同一个 uploadId 从已完成的块继续。
 * 用法：bun scripts/mos-multipart.ts <本地文件> <桶> <键> [uploadId]
 */
import { openClient, serviceOrigin } from "../src/client.ts";
import { s3Credentials, signS3Request } from "../src/s3-sign.ts";
import { mosFetch } from "../src/tls-fetch.ts";
import { objectUrl } from "../src/work-files.ts";

const root = import.meta.dir + "/..";
const { env, namespace } = await openClient(root);
const [file, bucket, key, resumeId] = process.argv.slice(2);
if (!file || !bucket || !key) {
  console.error("用法：mos-multipart <本地文件> <桶> <键> [uploadId]");
  process.exit(1);
}
const bytes = new Uint8Array(await Bun.file(file).arrayBuffer());
const partSize = 8 * 1024 * 1024;
const creds = s3Credentials(env);

async function s3(method: string, url: URL, body?: Uint8Array) {
  const headers: Record<string, string> = { "x-s3dfs-namespace": namespace };
  if (creds) Object.assign(headers, signS3Request({ method, url, body, credentials: creds }));
  const res = await mosFetch(env, url, { method, headers, body });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url.pathname} ${res.status} ${text}`);
  return { res, text };
}

const base = new URL(objectUrl(serviceOrigin(env, "s3dfs"), { bucket, key }));
let uploadId = resumeId ?? "";
if (!uploadId) {
  const start = new URL(base);
  start.searchParams.set("uploads", "");
  const { text } = await s3("POST", start);
  uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(text)?.[1] ?? "";
  if (!uploadId) throw new Error("没有拿到 uploadId");
  console.log(`uploadId ${uploadId}`);
}

const parts: { n: number; etag: string }[] = [];
for (let offset = 0, n = 1; offset < bytes.length; offset += partSize, n += 1) {
  const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + partSize));
  const url = new URL(base);
  url.searchParams.set("uploadId", uploadId);
  url.searchParams.set("partNumber", String(n));
  const { res } = await s3("PUT", url, chunk);
  const etag = (res.headers.get("etag") ?? "").replace(/"/g, "");
  parts.push({ n, etag });
  console.log(`块 ${n} ${chunk.length} 字节`);
}

const done = new URL(base);
done.searchParams.set("uploadId", uploadId);
const xml = `<CompleteMultipartUpload>${parts.map((p) => `<Part><PartNumber>${p.n}</PartNumber><ETag>${p.etag}</ETag></Part>`).join("")}</CompleteMultipartUpload>`;
await s3("POST", done, new TextEncoder().encode(xml));
console.log(`已完成 ${bucket}/${key}`);
