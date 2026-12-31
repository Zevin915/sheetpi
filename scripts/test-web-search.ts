// 客户端联网搜索（2026-12-24）：可用性判定纯函数回归
// 运行：pnpm tsx scripts/test-web-search.ts
import { webSearchMode } from "../src/webSearch";

let pass = 0;
const fail: string[] = [];
function check(cond: unknown, msg: string) {
  if (cond) { pass++; console.log("ok:   " + msg); }
  else { fail.push(msg); console.log("FAIL: " + msg); }
}

// ---- 可用性矩阵（provider × 模型 × 开关）----
check(webSearchMode(false, "deepseek", "deepseek-flash") === "off", "开关关 → off（任何 provider/模型）");
check(webSearchMode(false, "openai", "local/qwen4") === "off", "开关关（本地）→ off");
check(webSearchMode(true, "deepseek", "deepseek-flash") === "server", "DeepSeek + deepseek-flash + 开 → server（服务端工具优先）");
check(webSearchMode(true, "deepseek", "deepseek-v4-pro") === "client", "DeepSeek + 非 flash 模型 + 开 → client（应用内置搜索）");
check(webSearchMode(true, "openai", "local/qwen4") === "client", "本地 provider + 开 → client");
check(webSearchMode(true, "openai", "whatever") === "client", "本地 provider 任意模型 + 开 → client");

console.log(`\n===== ${pass} 项通过，${fail.length} 项失败 =====`);
if (fail.length) process.exit(1);
