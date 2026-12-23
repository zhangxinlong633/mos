/** 升级后探活：本机 stardust 健康就退出 0。TLS 打开时带本机证书。 */
import { openClient, serviceOrigin } from "../src/client.ts";
import { mosFetch } from "../src/tls-fetch.ts";

const { env } = await openClient(import.meta.dir + "/..");
const ok = await mosFetch(env, `${serviceOrigin(env, "stardust")}/health`, { signal: AbortSignal.timeout(2000) })
  .then((res) => res.ok)
  .catch(() => false);
process.exit(ok ? 0 : 1);
