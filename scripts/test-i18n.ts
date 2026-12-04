// i18n 运行时机制回归：类型缺键被挡、t/tf 两种语言取值正确、占位符替换、切换通知、系统语言识别
// 运行：pnpm tsx scripts/test-i18n.ts
//
// 这里验证的是“机制”，不是某条文案。机制坏了，后面所有文案都白做。
import { langFromTag, getLang, getLangPref, onLangChange, setLangPref, t, tf, tIn } from "../src/i18n";

let pass = 0;
const fail: string[] = [];
function check(cond: unknown, msg: string) {
  if (cond) { pass++; console.log("ok:   " + msg); }
  else { fail.push(msg); console.log("FAIL: " + msg); }
}

// ---- 1. 初始状态（Node 22 自带 navigator.language="en-US" 且只读；浏览器里一定有 navigator，所以这里不断言具体语言）----
check(getLangPref() === "system", `初始偏好 = 跟随系统（实际 ${getLangPref()}）`);
check(["zh-CN", "en-US"].includes(getLang()), `初始语言是合法值（实际 ${getLang()}）`);

// ---- 2. 两种语言都能取到，且不是键名本身 ----
setLangPref("zh-CN");
check(getLang() === "zh-CN", `显式切到中文（实际 ${getLang()}）`);
check(t("common.save") === "保存", `中文：common.save = ${t("common.save")}`);
setLangPref("en-US");
check(getLang() === "en-US", `切换后 getLang() = ${getLang()}`);
check(t("common.save") === "Save", `英文：common.save = ${t("common.save")}`);
check(tIn("zh-CN", "common.save") === "保存", "tIn 不看当前语言：中文包取值正确");
setLangPref("zh-CN");
check(t("common.save") === "保存", "切回中文后取值正确");

// ---- 3. 占位符（直接测产品的 tf，不在测试里重写一遍替换逻辑）----
setLangPref("zh-CN");
check(tf("lang.current", { name: "中文" }) === "当前：中文", `中文占位符替换（实际「${tf("lang.current", { name: "中文" })}」）`);
setLangPref("en-US");
check(tf("lang.current", { name: "English" }) === "Current: English", `英文占位符替换（实际「${tf("lang.current", { name: "English" })}」）`);
check(tf("lang.current", {}) === "Current: {name}", `没传的占位符原样保留，便于发现漏传（实际「${tf("lang.current", {})}」）`);
check(t("lang.hint") === "Takes effect immediately. No restart needed.", "无占位符的键 t() 直接取值");

// ---- 4. 切换通知 ----
{
  setLangPref("zh-CN");                       // 先归位，确保下面第一句是真变化
  const seen: string[] = [];
  const off = onLangChange((l) => { seen.push(l); });
  setLangPref("en-US");          // 变化 → 通知
  setLangPref("en-US");          // 没变 → 不通知
  off();
  setLangPref("zh-CN");          // 已取消订阅 → 不通知
  check(seen.length === 1 && seen[0] === "en-US", `切换通知：只在真正变化时通知一次（收到 ${JSON.stringify(seen)}）`);
}

// ---- 5. 跟随系统：语言标签解析（纯函数，不依赖全局 navigator）----
check(langFromTag("en-US") === "en-US", "en-US → en-US");
check(langFromTag("en-GB") === "en-US", "en-GB → en-US（英语变体都归 en-US）");
check(langFromTag("en") === "en-US", "en → en-US");
check(langFromTag("en_US") === "en-US", "en_US（下划线写法）→ en-US");
check(langFromTag("zh-CN") === "zh-CN", "zh-CN → zh-CN");
check(langFromTag("ja-JP") === "zh-CN", "ja-JP → zh-CN（非英文一律中文）");
check(langFromTag("") === "zh-CN", "空串 → zh-CN");
check(langFromTag(undefined) === "zh-CN", "undefined → zh-CN");

// ---- 6. 不存在的键：运行时原样返回键名（界面上一眼能看出来）；编译期由类型挡住 ----
check(t("no.such.key" as any) === "no.such.key", "不存在的键原样返回键名");

console.log(`\n===== i18n 机制：${pass} 项通过，${fail.length} 项失败 =====`);
if (fail.length) process.exit(1);
