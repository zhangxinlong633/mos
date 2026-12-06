/** Mos 控制台 API 网关（Bun）。业务仍在仓库根的四分部。 */
import path from "node:path";

process.env.MOS_ROOT = process.env.MOS_ROOT ?? path.resolve(import.meta.dir, "../../..");
await import("../../../scripts/client-serve.ts");
