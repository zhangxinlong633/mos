/**
 * 命名空间授权。
 * 用法：bun scripts/mos-grant.ts list
 *       bun scripts/mos-grant.ts set <主体> <命名空间> read|submit|ops
 *       bun scripts/mos-grant.ts drop <主体> [命名空间]
 *       bun scripts/mos-grant.ts bootstrap [主体]
 * 开了 MOS_AUTHZ=1 以后，operate 按这里的记录检查。
 */
import { resolve } from "node:path";
import { openClient } from "../src/client.ts";
import {
  ROLE_LABEL,
  authzEnabled,
  checkNamespace,
  checkSubject,
  listGrants,
  parseRole,
  dropGrant,
  readGrant,
  requireGrant,
  writeGrant,
} from "../src/grant.ts";

const root = resolve(import.meta.dir, "..");
const { env, namespace } = await openClient(root);
const [command = "list", ...args] = process.argv.slice(2);
const actor = (env.MOS_CALLER || process.env.MOS_CALLER || process.env.MOS_ACTOR || process.env.USER || "operator").trim();

try {
  if (authzEnabled(env) && (command === "set" || command === "drop")) {
    const existing = await listGrants(env);
    if (existing.length) await requireGrant(env, { subject: actor, namespace, need: "ops" });
  }
  if (command === "list") {
    const rows = await listGrants(env);
    if (!rows.length) console.log("还没有授权记录。");
    for (const row of rows) {
      const parts = Object.entries(row.roles).map(([ns, role]) => `${ns}=${ROLE_LABEL[role]}`);
      console.log(`${row.subject.padEnd(16)} ${parts.join(" ")}`);
    }
  } else if (command === "set") {
    const subject = checkSubject(args[0] ?? "");
    const namespace = checkNamespace(args[1] ?? "");
    const role = parseRole(args[2] ?? "");
    const current = (await readGrant(env, subject)) ?? { subject, roles: {} };
    current.roles[namespace] = role;
    await writeGrant(env, current);
    console.log(`${subject} 在 ${namespace} 是${ROLE_LABEL[role]}`);
  } else if (command === "drop") {
    const subject = checkSubject(args[0] ?? "");
    const current = await readGrant(env, subject);
    if (!current) throw new Error(`没有 ${subject} 的授权。`);
    if (args[1]) {
      delete current.roles[checkNamespace(args[1])];
    } else {
      current.roles = {};
    }
    if (Object.keys(current.roles).length) await writeGrant(env, current);
    else await dropGrant(env, subject);
    console.log(args[1] ? `已去掉 ${subject} 在 ${args[1]} 的授权` : `已去掉 ${subject} 的全部授权`);
  } else if (command === "bootstrap") {
    const subject = checkSubject(args[0] || actor);
    const current = (await readGrant(env, subject)) ?? { subject, roles: {} };
    current.roles[namespace] = "ops";
    await writeGrant(env, current);
    console.log(`${subject} 在 ${namespace} 是运维。打开 MOS_AUTHZ=1 之前先做这一步。`);
  } else {
    throw new Error("用法：mos-grant list | set <主体> <命名空间> read|submit|ops | drop <主体> [命名空间] | bootstrap [主体]");
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
