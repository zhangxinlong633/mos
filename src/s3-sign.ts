/**
 * S3DFS 对象接口的 SigV4 签名。
 *
 * s3dfs 配了 S3DFS_ACCESS_KEY / S3DFS_SECRET_KEY 后，对象读写要带 AWS4
 * 签名。Mos 不复制 stardust 的 S3 客户端，只实现自己需要的最小部分：
 * 头部签名（给网关/运维读对象）和预签名 URL（给任务里的 curl 读写）。
 */
import { createHash, createHmac } from "node:crypto";

export type S3Credentials = {
  accessKey: string;
  secretKey: string;
  region: string;
};

export function s3Credentials(env: Record<string, string | undefined>): S3Credentials | null {
  const accessKey = (env.S3DFS_ACCESS_KEY ?? "").trim();
  const secretKey = (env.S3DFS_SECRET_KEY ?? "").trim();
  if (!accessKey && !secretKey) return null;
  if (!accessKey || !secretKey) {
    throw new Error("S3DFS_ACCESS_KEY 和 S3DFS_SECRET_KEY 要同时设置");
  }
  const region = (env.S3DFS_REGION ?? "").trim() || "us-east-1";
  return { accessKey, secretKey, region };
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

function canonicalUri(path: string): string {
  if (!path || path === "/") return "/";
  return path
    .split("/")
    .map((part) => {
      try {
        return encodeRfc3986(decodeURIComponent(part));
      } catch {
        return encodeRfc3986(part);
      }
    })
    .join("/");
}

function canonicalQuery(query: URLSearchParams): string {
  const pairs: [string, string][] = [];
  for (const [key, value] of query.entries()) {
    if (key.toLowerCase() === "x-amz-signature") continue;
    pairs.push([encodeRfc3986(key), encodeRfc3986(value)]);
  }
  pairs.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
  return pairs.map(([key, value]) => `${key}=${value}`).join("&");
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function signingKey(secret: string, date: string, region: string): Buffer {
  return hmac(hmac(hmac(hmac(`AWS4${secret}`, date), region), "s3"), "aws4_request");
}

function toAmzDate(now: Date): string {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function canonicalHeaders(headers: Record<string, string>, signedNames: string[]): string {
  return signedNames
    .map((name) => `${name}:${(headers[name] ?? "").trim().replace(/\s+/g, " ")}\n`)
    .join("");
}

function signatureFor(input: {
  method: string;
  url: URL;
  headers: Record<string, string>;
  signedNames: string[];
  payloadHash: string;
  amzDate: string;
  scope: string;
  secret: string;
}): string {
  const canonical = [
    input.method.toUpperCase(),
    canonicalUri(input.url.pathname),
    canonicalQuery(input.url.searchParams),
    canonicalHeaders(input.headers, input.signedNames),
    input.signedNames.join(";"),
    input.payloadHash,
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    input.amzDate,
    input.scope,
    sha256Hex(canonical),
  ].join("\n");
  const [date, region] = input.scope.split("/");
  if (!date || !region) throw new Error("credential scope 不完整");
  return hmac(signingKey(input.secret, date, region), stringToSign).toString("hex");
}

/** HTTP 头部签名。返回的头里不含 host；调用方正常发请求即可，fetch 会设置 Host。 */
export function signS3Request(input: {
  method: string;
  url: URL;
  credentials: S3Credentials;
  body?: Uint8Array | string;
  now?: Date;
}): Record<string, string> {
  const now = input.now ?? new Date();
  const amzDate = toAmzDate(now);
  const payloadHash = sha256Hex(input.body ?? new Uint8Array());
  const signedNames = ["host", "x-amz-content-sha256", "x-amz-date"];
  const headers: Record<string, string> = {
    host: input.url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  const scope = `${amzDate.slice(0, 8)}/${input.credentials.region}/s3/aws4_request`;
  const signature = signatureFor({
    method: input.method,
    url: input.url,
    headers,
    signedNames,
    payloadHash,
    amzDate,
    scope,
    secret: input.credentials.secretKey,
  });
  return {
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKey}/${scope}, SignedHeaders=${signedNames.join(";")}, Signature=${signature}`,
  };
}

/** 查询串预签名，给任务里的 curl 等无凭据程序读写一段时间的对象。 */
export function presignS3Url(input: {
  method: string;
  url: URL;
  credentials: S3Credentials;
  expiresSec?: number;
  now?: Date;
  headers?: Record<string, string>;
}): string {
  const now = input.now ?? new Date();
  const amzDate = toAmzDate(now);
  const expiresSec = Math.max(1, Math.min(604_800, Math.floor(input.expiresSec ?? 6 * 60 * 60)));
  const scope = `${amzDate.slice(0, 8)}/${input.credentials.region}/s3/aws4_request`;
  const url = new URL(input.url.toString());
  const query = new URLSearchParams(url.searchParams);
  const headers: Record<string, string> = { host: url.host };
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    headers[name.toLowerCase()] = value;
  }
  const signedNames = Object.keys(headers).sort();
  query.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
  query.set("X-Amz-Credential", `${input.credentials.accessKey}/${scope}`);
  query.set("X-Amz-Date", amzDate);
  query.set("X-Amz-Expires", String(expiresSec));
  query.set("X-Amz-SignedHeaders", signedNames.join(";"));
  url.search = query.toString();
  const payloadHash = "UNSIGNED-PAYLOAD";
  const signature = signatureFor({
    method: input.method,
    url,
    headers,
    signedNames,
    payloadHash,
    amzDate,
    scope,
    secret: input.credentials.secretKey,
  });
  query.set("X-Amz-Signature", signature);
  url.search = query.toString();
  return url.toString();
}
