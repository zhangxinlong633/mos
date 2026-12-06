/** 把 config/config.json5 的非密钥字段同步到 .neo/config.json5，保留本机 api_key。 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import JSON5 from "json5";

const root = resolve(import.meta.dir, "..");
const srcPath = resolve(root, "config/config.json5");
const dstPath = resolve(root, ".neo/config.json5");

const srcCfg = JSON5.parse(readFileSync(srcPath, "utf8")) as Record<string, any>;
const dstCfg = (existsSync(dstPath) ? JSON5.parse(readFileSync(dstPath, "utf8")) : { model: {} }) as Record<string, any>;
const apiKey = dstCfg?.model?.api_key;

dstCfg.model = { ...(srcCfg.model || {}), ...(dstCfg.model || {}) };
if (apiKey != null) dstCfg.model.api_key = apiKey;
dstCfg.bootstrap = srcCfg.bootstrap;
dstCfg.memory = srcCfg.memory;
dstCfg.session = srcCfg.session;
dstCfg.roles = srcCfg.roles;
dstCfg.capability_matrix = srcCfg.capability_matrix;
dstCfg.dags = srcCfg.dags;

writeFileSync(dstPath, `${JSON5.stringify(dstCfg, null, 2)}\n`);
const names = (dstCfg.capability_matrix?.commands || []).map((c: { name: string }) => c.name);
console.log(`synced ${dstPath}`);
console.log(`api_key preserved: ${Boolean(apiKey && String(apiKey).length > 0)}`);
console.log(`commands: ${names.join(",")}`);
