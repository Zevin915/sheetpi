// 「设置 → 功能显示」开关的注册表与接线约束（离线源码断言）
//
// 说明：appHelpers.ts 顶部 import 了 ./univer（引到 @univerjs/preset-sheets-filter，Node 里加载即崩），
//      无法直接 import，所以与 test-daily.ts / test-regress-assistant.ts 同一做法：读源码 + 正则把关。
//      注册表解析只认 FEATURE_GROUPS 块内的 { key, label } 字面量，不会误伤文件里其他 key/label 对象。
// 运行：pnpm exec tsx scripts/test-feature-toggles.ts
import { readFileSync } from "node:fs";
import { featureBlocksOf } from "../src/featureToggles";

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

const helpers = src("../src/appHelpers.ts");
const app = src("../src/App.tsx");
const settings = src("../src/modals/SettingsModal.tsx");
const css = src("../src/App.css");

/* ---------- 1) 解析注册表 ---------- */

const block = helpers.slice(helpers.indexOf("export const FEATURE_GROUPS"), helpers.indexOf("export const FEATURE_DEFS"));
// 分组标题也是 getter（get title() { return t("featureGroup.x"); }）
assert(block.length > 100, "前置：FEATURE_GROUPS 块能定位");
// 双语改造后 label 是 getter：{ key: "x", get label() { return t("feature.x"); } }
// 两种写法都要认（旧的 label: "文字" 和新的 get label()），label 值取键名末段作为标识
const itemRe = /\{\s*key:\s*"([A-Za-z0-9]+)",\s*(?:get label\(\)\s*\{\s*return t\("([^"]+)"\);\s*\}|label:\s*"([^"]*)")(?:,\s*subOf:\s*"([A-Za-z0-9]+)")?\s*\}/g;
const items: { key: string; label: string; subOf?: string }[] = [...block.matchAll(itemRe)].map((m) => ({ key: m[1], label: m[2] ?? m[3], subOf: m[4] }));
const keys = items.map((f) => f.key);
const keySet = new Set(keys);

// 原有 27 个 key：用户偏好按 key 存在 localStorage，改名即失效，一个都不许少
const OLD_KEYS = [
  "new", "open", "save", "saveAs", "recents",
  "beautify", "filter", "freeze", "group", "text2num", "sort", "dateTools", "summary", "toc", "search", "sheets", "dataTools", "chart", "chartCollection", "sql", "native",
  "formatbar", "autosave", "status", "navBall", "edgeNav", "ai",
];
assert(OLD_KEYS.length === 27, "前置：旧 key 清单是 27 个");
const missingOld = OLD_KEYS.filter((k) => !keySet.has(k));
assert(missingOld.length === 0, `原有 27 个 key 全部还在${missingOld.length ? `（缺：${missingOld.join(",")}）` : ""}`);

// 新增 key：本轮加的 27 个（语音助手、对齐方式等），必须都在注册表里
const NEW_KEYS = [
  "exportCsv", "undo", "redo",
  "fbFont", "fbStyles", "fbPainter", "fbTextColor", "fbBgColor", "fbHAlign", "fbVAlign", "fbWrap", "fbMerge", "fbBorder", "fbClear", "fbNumFmt", "rowColSize",
  "meta", "skills", "pages", "voice", "helpBtn", "minimalBtn", "fullscreenBtn", "formulaBar", "footerSum", "zoomCtl", "gridlineBtn",
];
assert(NEW_KEYS.length === 27, "前置：新 key 清单是 27 个");
const missingNew = NEW_KEYS.filter((k) => !keySet.has(k));
assert(missingNew.length === 0, `27 个新 key 都已注册${missingNew.length ? `（缺：${missingNew.join(",")}）` : ""}`);
assert(keys.length === 54, `注册表共 54 个开关（实际 ${keys.length}）`);

// key 不重复
let dup: string | null = null;
const seen = new Set<string>();
for (const k of keys) { if (seen.has(k)) dup = k; seen.add(k); }
assert(dup === null, `注册表 key 不重复${dup ? `（重复：${dup}）` : ""}`);

// label 不为空；subOf 指向的宿主必须存在，且宿主自己不能是细分开关（不允许多级嵌套）
assert(items.every((f) => f.label.trim().length > 0), "每个开关都有非空 label");
const badSub = items.filter((f) => f.subOf && (!keySet.has(f.subOf) || items.find((x) => x.key === f.subOf)?.subOf));
assert(badSub.length === 0, `subOf 宿主都存在且是一级开关${badSub.length ? `（坏：${badSub.map((f) => f.key).join(",")}）` : ""}`);

// 分组：标题非空、每组至少一项
// 分组标题现在是 getter：get title() { return t("featureGroup.<id>"); }。核对 id 与顺序。
const titles = [...block.matchAll(/get title\(\)\s*\{\s*return t\("featureGroup\.(\w+)"\)/g)].map((m) => m[1]);
assert(titles.length === 4 && titles.every((t) => t.trim().length > 0), `注册表分 4 组且标题非空（实际：${titles.join(" / ")}）`);
assert(titles.join("|") === "files|data|format|ui", "分组标题与顺序：文件 / 数据处理 / 格式栏 / 界面与顶栏");

/* ---------- 2) 默认全部显示 ---------- */

// DEFAULT_OFF 必须是空集：新开关默认显示、恢复默认也回到全显
const defOff = helpers.match(/DEFAULT_OFF\s*=\s*new Set<string>\(\[([^\]]*)\]\)/);
assert(!!defOff && defOff[1].trim() === "", "DEFAULT_OFF 是空集（所有开关默认显示）");

/* ---------- 3) loadFeatures() 合并语义：旧偏好不吞掉新开关 ---------- */

// 展开顺序必须是 ALL_ON 在前、localStorage 在后：旧 JSON 只存了旧 key，新 key 才能保持默认的 true
const loadSrc = helpers.match(/return\s*\{\s*\.\.\.ALL_ON,\s*\.\.\.JSON\.parse\(localStorage\.getItem\("sheetpi\.features"\) \?\? "\{\}"\)\s*\};/);
assert(!!loadSrc, "loadFeatures() 先铺 ALL_ON 再合并本地偏好（旧偏好只覆盖它存过的 key）");
// 用解析出的 key 模拟同一合并：旧偏好只关掉 ai 时，新 key（voice 等）必须仍是显示
{
  const stored: Record<string, boolean> = { ai: false };   // 模拟旧版用户存过的偏好
  const allOn = Object.fromEntries(keys.map((k) => [k, true]));
  const merged = { ...allOn, ...stored };
  assert(merged.ai === false, "模拟合并：旧偏好关掉的 ai 仍为隐藏");
  assert(NEW_KEYS.every((k) => merged[k] === true), "模拟合并：27 个新 key 在旧偏好下仍是显示");
}

/* ---------- 4) App.tsx 接线：没有孤儿开关，也没有接了不存在的线 ---------- */

// 源码里每个 has("…") 字面量（排除 Map/Set 的 .has("…")）都必须在注册表里
const hasRe = /(?<![.\w])has\("([A-Za-z0-9]+)"\)/g;
const wired = new Set<string>();
for (const file of [app, settings, ...[]]) {
  for (const m of file.matchAll(hasRe)) wired.add(m[1]);
}
const orphans = [...wired].filter((k) => !keySet.has(k));
assert(orphans.length === 0, `源码 has("…") 的 key 都在注册表里（无孤儿接线）${orphans.length ? `（坏：${orphans.join(",")}）` : ""}`);

// 反向：注册表里每个 key 都要在 App.tsx / SettingsModal.tsx 接上线（不然设置里看得见、界面却不生效）
const notWired = keys.filter((k) => !wired.has(k));
assert(notWired.length === 0, `注册表每个 key 都有 has("…") 接线${notWired.length ? `（缺：${notWired.join(",")}）` : ""}`);

/* ---------- 5) 关键接线抽查 ---------- */

// formatbar 总开关包裹整段细分开关；细分开关各自独立出现在总开关块内
assert(app.includes('{has("formatbar") && (<>'), "格式栏总开关包裹细分开关");
assert(NEW_KEYS.filter((k) => k.startsWith("fb")).every((k) => app.includes(`has("${k}")`)), "12 个 fb* 细分开关都已接线");

// 语音助手（麦克风悬浮球）独立开关，且不能混进 navBall 的条件（两者是右下角两个不同的悬浮控件）
const orbAt = app.indexOf('!showVoice && !showAgent && has("voice")');
const orbBlock = app.slice(orbAt, orbAt + 300);   // 从条件表达式起到按钮 JSX 结束
assert(orbAt >= 0, "语音助手按钮挂 voice 开关（条件：!showVoice && !showAgent && has(voice)）");
assert(orbBlock.includes('className={"siri-orb') && !orbBlock.includes("navBall"), "语音助手按钮的条件里没有 navBall");
const ballAt = app.indexOf("<DirectionBall");
const ballBlock = app.slice(ballAt, app.indexOf("/>", ballAt) + 2);   // DirectionBall 是自闭合标签，没有 </DirectionBall>
assert(ballBlock.includes('has("navBall")') && ballBlock.includes('has("edgeNav")') && !ballBlock.includes('has("voice")'), "方向盘组件只挂 navBall/edgeNav，不挂 voice");

// zoomCtl / gridlineBtn 是 Univer 自己画的底栏控件：根节点类 + CSS 隐藏
assert(app.includes('hide-zoom-ctl') && app.includes('hide-gridline-btn'), "zoomCtl / gridlineBtn 挂根节点类");
assert(css.includes(".app.hide-zoom-ctl") && css.includes(".app.hide-gridline-btn"), "App.css 有对应隐藏规则");

// meta/skills/pages 与 ai 取与：老用户关掉 ai 时整排仍然消失（行为不变）
assert(app.includes('has("ai") && has("meta")') && app.includes('has("ai") && has("skills")') && app.includes('has("ai") && has("pages")'), "meta/skills/pages 与 ai 总开关取与");
// 导出 CSV 只看自己的开关（以前嵌在“另存为”的判断里跟着它显隐，设置里却显示成独立开关，对不上）
assert(app.includes('{has("exportCsv") && (') && !app.includes('has("saveAs") && has("exportCsv")'), "导出 CSV 的开关独立于另存为");

// 设置弹窗按注册表渲染（分组 + note + 细分缩进），且保留恢复默认按钮
assert(settings.includes("FEATURE_GROUPS.map"), "设置弹窗按 FEATURE_GROUPS 渲染");
assert(settings.includes("settings-group-note") && settings.includes('"settings-item" + (f.subOf ? " sub" : "")'), "设置弹窗渲染分组说明与细分缩进");
assert(app.includes("resetFeatures") && app.includes('localStorage.removeItem("sheetpi.features")'), "恢复默认会清空本地开关偏好");
assert(settings.includes("resetAllSettings"), "设置弹窗保留「恢复全部默认」入口");

// 设置页的排法：细分开关跟着宿主总开关成一族（以前混排在两列里，缩进忽有忽无）
const blocks = featureBlocksOf(items);
const flat = blocks.flatMap((b) => [b.item.key, ...b.subs.map((f) => f.key)]);
assert(blocks.length === 39 && flat.length === 54, `排成 39 块、54 个开关一个不少（实际 ${blocks.length} 块 / ${flat.length} 个）`);
assert(new Set(flat).size === 54 && keys.every((k) => flat.includes(k)), "每个开关恰好出现在一块里");
const subsOfBlock = (k: string) => blocks.find((b) => b.item.key === k)?.subs.map((f) => f.key) ?? null;
assert(JSON.stringify(subsOfBlock("ai")) === JSON.stringify(["meta", "skills", "pages"]), "智能助手按钮这一族：工作簿结构、技能中心、页面");
assert(subsOfBlock("formatbar")?.length === 12, "格式栏总开关这一族：12 个细分开关");
// 宿主不在这一组里的孤儿细分开关照常显示；顺序不变
const orphan = featureBlocksOf([{ key: "a", label: "甲" }, { key: "x", label: "孤", subOf: "nope" }, { key: "b", label: "乙" }]);
assert(orphan.map((b) => b.item.key).join(",") === "a,b,x" && orphan[2].subs.length === 0, "孤儿细分开关不会丢");
assert(settings.includes("featureBlocksOf(g.items)") && settings.includes("settings-family-subs"), "设置弹窗按族渲染细分开关");
assert(css.includes(".settings-family { grid-column: 1 / -1; }") && css.includes("border-left: 2px solid var(--border)"), "一族占满一行，细分开关左侧有竖线连着");

// 帮助里说明「隐藏按钮不影响快捷键」
// 双语改造后这句话在中文语言包里（help.settings.detail）
assert(src("../src/i18n/zh-CN.ts").includes("对应快捷键"), "帮助条目说明快捷键不受开关影响");

/* ---------- 结果 ---------- */

console.log(`\n===== ${ok} 项通过，${fail} 项失败 =====`);
process.exit(fail ? 1 : 0);
