/**
 * 把声明的输入/输出挂成本地目录。需要本机已安装 s3dfs FUSE。
 * 用法：bun scripts/mos-mount.ts <挂载点> [桶]
 */
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { openClient } from "../src/client.ts";

const root = import.meta.dir + "/..";
const { env, namespace } = await openClient(root);
const mount = path.resolve(process.argv[2] || path.join(root, "var/mount"));
const bucket = process.argv[3] || "files";
mkdirSync(mount, { recursive: true });
const bin = process.env.S3DFS_FUSE || "s3dfs-fuse";
const result = spawnSync(bin, ["--bucket", bucket, "--namespace", namespace, mount], {
  encoding: "utf8",
  env: { ...process.env, ...env },
});
if (result.status !== 0) {
  console.error(result.stderr || `没有挂上。请安装 s3dfs FUSE，或设置 S3DFS_FUSE。任务仍可用 MOS_INPUT_n / MOS_OUTPUT_n。`);
  process.exit(result.status ?? 1);
}
console.log(`已挂 ${bucket} 到 ${mount}，命名空间 ${namespace}。输入目录请再设只读。`);
