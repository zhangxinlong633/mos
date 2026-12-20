// 输出本机各组件的拉起配置，供 up.sh eval。配置有误时报错退出，不拉起任何服务。
import { clusterLayout } from "../src/cluster-config.ts";

try {
  const { mode, vars } = clusterLayout(process.env);
  const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
  console.log(`MOS_MODE=${mode}`);
  for (const [key, value] of Object.entries(vars)) console.log(`${key}=${quote(value)}`);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
