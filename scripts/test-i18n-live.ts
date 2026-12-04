// “切换语言后立刻生效”回归：任何**模块级常量**里存了 t() 的结果，切换语言都不会更新。
// 2026-12-04 在 help.ts 上真实踩到：HELP_ENTRIES 是常量数组，切到中文读到的还是英文。
// 这个测试专门覆盖这类“加载时求值”的陷阱——它比“能编译”更能说明双语是不是真的可用。
// 运行：pnpm exec tsx scripts/test-i18n-live.ts
import { setLangPref } from "../src/i18n";
import { HELP_ENTRIES, HELP_BUTTONS, helpButton, helpById, categoryLabel } from "../src/help";

let ok = 0; const bad: string[] = [];
const ck = (c: unknown, m: string) => { if (c) { ok++; console.log("ok:   " + m); } else { bad.push(m); console.log("FAIL: " + m); } };
const CJK = /[\u4e00-\u9fff]/;

// ---- 帮助中心：同一个对象，切语言后再读必须变 ----
setLangPref("zh-CN");
const zhTitle = HELP_ENTRIES[0].title;
const zhCount = HELP_ENTRIES.length;
setLangPref("en-US");
const enTitle = HELP_ENTRIES[0].title;
ck(CJK.test(zhTitle) && !CJK.test(enTitle), `同一条帮助切语言后跟着变：中文「${zhTitle}」→ 英文「${enTitle}」`);
ck(HELP_ENTRIES.length === zhCount, `切换语言不改变条目数（${zhCount}）`);

// ---- 每个条目、每个按钮在两种语言下都不是键名、英文下没有中文 ----
const allEntriesOk = HELP_ENTRIES.every((e) => !e.title.includes("help.") && !e.summary.includes("help."));
ck(allEntriesOk, "所有帮助条目的标题/摘要都不是键名");
const enAllClean = HELP_ENTRIES.every((e) =>
  !CJK.test(e.title) && !CJK.test(e.summary) && !CJK.test(e.detail) && (!e.example || !CJK.test(e.example)));
ck(enAllClean, `英文模式下 ${HELP_ENTRIES.length} 条帮助没有残留中文`);
const btnIds = Object.keys(HELP_BUTTONS);
const enBtnClean = btnIds.every((id) => {
  const b = helpButton(id)!;
  return b && !CJK.test(b.label) && !b.label.includes(".") && (!b.text || !CJK.test(b.text) || b.text === "Σ" || b.text === "⌘" || b.text === "fx" || b.text === "SQL" || b.text === "?");
});
ck(enBtnClean, `英文模式下 ${btnIds.length} 个帮助按钮的 label 全是英文、不是键名`);

// ---- 分类名跟着语言变 ----
setLangPref("zh-CN");
const zhCat = categoryLabel("start");
setLangPref("en-US");
const enCat = categoryLabel("start");
ck(zhCat === "开始" && enCat === "Getting Started", `分类名跟随语言：${zhCat} → ${enCat}`);

// ---- 按按钮文字匹配（帮助模式）：两种语言下都能匹配到 ----
setLangPref("zh-CN");
const zhHit = helpById("filter").title;
setLangPref("en-US");
const enHit = helpById("filter").title;
ck(zhHit === "筛选" && enHit === "Filter", `helpById 跟随语言：${zhHit} → ${enHit}`);

setLangPref("zh-CN");
console.log(`\n===== 切换语言即时生效：${ok} 项通过，${bad.length} 项失败 =====`);
if (bad.length) process.exit(1);
