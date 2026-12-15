// ⑨ window.confirm 全面下线 / ⑦ CLI 打开路径 fs scope 友好提示 / ⑧ 网格撤销快捷键 的接线约束
//    + Windows 第二批：window.prompt 下线（appPrompt）/ 页面删除确认 / Ctrl+D 单撤销单元
//
// 背景（Windows 第二轮回归）：
//   ⑨ Tauri dialog 插件把 window.confirm 垫成 async 函数，同步调用点 if(!window.confirm(...))
//     拿到 Promise 恒真值 = 自动点确定 → 覆盖外部修改文件等数据丢失场景完全不设防。
//     修法：统一应用内确认弹窗 appConfirm（返回 Promise<boolean>，App 渲染弹窗并 resolve），
//     所有同步调用点换 await appConfirm(...)。
//   ⑦ CLI 参数打开 .xlsx/.csv 之外的文件会撞 fs 插件的「forbidden path」英文报错；
//     readTauriPath 读文件前先按扩展名给中文提示（.xls → 与对话框路径同一句旧格式提示）。
//   ⑧ 网格里 Cmd/Ctrl+Z 依赖 Univer shortcut 的前置条件（焦点在 data-u-comp=editor 的元素上），
//     表格交互后焦点在 body/canvas → 按键静默无效（Windows 实测「第 1 次 Ctrl+Z 无可见效果」）。
//     修法：应用层接管网格上下文的撤销/重做按键，与工具栏按钮同走 facade undo/redo。
//     第二批补充根因：Ctrl+D 两步撤销来自 Univer 原生 CopyDownShortcutItem（同键位、监听
//     window 捕获阶段且不看 defaultPrevented）——修法是 initUniver 里注册同绑定的更高优先级
//     快捷项指向空命令 NilCommand，把原生填充顶掉，填充只剩应用侧一条 runUndoGrouped 路径。
//   批二③ WebView2 不支持 window.prompt（调用直接返回 null 且无界面），ops/页面改名静默变取消。
//     修法：仿 appConfirm 的宿主模式新建 appPrompt（返回 Promise<string|null>，null=取消）。
//   批二② PageOverlay 顶栏删除页面直接删，挂 appConfirm（删除不可恢复提示）。
// 说明：App.tsx 依赖 Univer DOM 无法在 Node 里直接 import，接线用源码断言把关
//      （与 test-daily.ts / test-regress-assistant.ts 同一做法）。
// 运行：pnpm exec tsx scripts/test-confirm-undo.ts
import { readFileSync } from "node:fs";
import { appConfirm, setConfirmHost } from "../src/appConfirm";
import { appPrompt, setPromptHost } from "../src/appPrompt";
import { setLangPref } from "../src/i18n";

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

/* ---------- appConfirm：统一入口语义 ---------- */

async function testAppConfirm() {
  // 无宿主时退回原生 confirm：Node 里没有 window，必须 resolve(false)，绝不能挂起或抛错
  const r = await appConfirm("测试？");
  assert(r === false, "无宿主环境 appConfirm resolve(false)（不挂起、不自动同意）");

  // 宿主注册后：请求进宿主、resolve 生效、并发请求排队（后注册的先答，先来的不能被饿死）
  type Req = { message: string; resolve: (ok: boolean) => void };
  const received: Req[] = [];
  setConfirmHost((req) => received.push(req as Req));
  const p1 = appConfirm("第一问");
  const p2 = appConfirm("第二问");
  await new Promise((r) => setTimeout(r, 0));
  assert(received.length === 2, "两次 appConfirm 都送达宿主（并发排队，不互相覆盖）");
  assert(received[0].message === "第一问", "先问的先显示（队列顺序）");
  (received[0] as any).resolve(true);
  (received[1] as any).resolve(false);
  assert((await p1) === true && (await p2) === false, "宿主 resolve 后各调用点拿到各自的答案");
  setConfirmHost(null);
}

/* ---------- ⑨ 源码断言：window.confirm 调用点全部下线 ---------- */

function testNoWindowConfirm() {
  const files = [
    "src/App.tsx", "src/AgentSidebar.tsx", "src/PageOverlay.tsx", "src/SkillCenter.tsx",
    "src/files.ts", "src/features/chartWizard.ts", "src/features/ops.ts",
    "src/features/searchFeature.ts", "src/modals/PagesPanel.tsx",
  ];
  for (const f of files) {
    const s = src("../" + f);
    assert(!/window\.confirm\s*\(/.test(s), `${f} 不再直接调 window.confirm（⑨：Tauri 里它是 async 垫片，同步调用恒真）`);
  }

  const app = src("../src/App.tsx");
  // 宿主注册 + 弹窗 UI + 队列语义
  assert(/setConfirmHost\(\(req\) => \{/.test(app), "App 注册 appConfirm 宿主（弹窗宿主模式，仿 closeGate）");
  assert(/confirmQueueRef\.current\.push\(req\)/.test(app), "并发确认请求排队（先挂起的 Promise 不会被饿死）");
  assert(/confirmGate && \([\s\S]{0,200}modal-mask/.test(app), "App 渲染确认弹窗（modal-mask + modal-hint + 取消/确认）");
  assert(/settleConfirm\(false\)/.test(app) && /settleConfirm\(true\)/.test(app), "点遮罩/取消 = resolve(false)，确认 = resolve(true)");

  // ⑨ 清单里的 7 处调用点（8 行）全部 await appConfirm
  assert(/app\.confirm\.overwriteFile[\s\S]{0,40}\{ danger: true \}\)\)\)\s*\{\s*$/.test(app) || /!\(await appConfirm\(trf\("app\.confirm\.overwriteFile"/.test(app), "App.tsx 覆盖外部修改文件走 await appConfirm（⑨ 实证的数据丢失点）");
  assert(/canSparse && \(await appConfirm\(msg\)\)/.test(app), "App.tsx 稀疏打开确认走 await appConfirm（handleLargeOpen 已 async）");
  assert(/await handleLargeOpen\(r\)/.test(app), "handleLargeOpen 的调用点已 await（onOpen/openFromSystem/onRecent）");
  assert(/!\(await confirmPivotLoss\(doc, silent, preservePivot, decision\.dropReasons\)\)/.test(app) && /!\(await confirmPivotLoss\(doc, false, preservePivot, decision\.dropReasons\)\)/.test(app), "透视丢失确认两处调用点已 await（保存/最近打开）");
  assert(/!\(await appConfirm\(trf\("app\.confirm\.mergeDrops"/.test(app), "合并丢弃确认走 await appConfirm（toggleMerge 已 async）");
  assert(/onDelete=\{async \(id\) => \{[\s\S]{0,120}await appConfirm\(tr\("app\.confirm\.deleteChart"/.test(app), "删图表确认走 await appConfirm");
  assert(/!\(await appConfirm\(tr\("sb\.clearConvConfirm"\)/.test(src("../src/AgentSidebar.tsx")), "AgentSidebar 清空对话确认走 await appConfirm");
  assert(/manual && !\(await appConfirm\(tf\("sb\.compactConfirm"/.test(src("../src/AgentSidebar.tsx")), "AgentSidebar 压缩上下文确认走 await appConfirm");
  assert(/!\(await appConfirm\(t\("chart\.confirmReplaceCollection"\)/.test(src("../src/features/chartWizard.ts")), "图表集合覆盖确认走 await appConfirm（collectChartsWith 已 async）");
}

/* ---------- ⑦ 源码断言：CLI 打开路径的 fs scope 友好提示 ---------- */

function testFsScopeGuard() {
  const files = src("../src/files.ts");
  assert(/function assertPathInFsScope/.test(files), "files.ts 有 assertPathInFsScope 预检");
  const readIdx = files.indexOf("async function readTauriPath");
  const guardIdx = files.indexOf("assertPathInFsScope(name);");
  assert(readIdx > 0 && guardIdx > readIdx && guardIdx - readIdx < 400, "readTauriPath 一进来先做 scope 预检（在读文件/stat 之前）");
  assert(/\.xls\$\/i\.test\(name\)\) throw new Error\(t\("files\.legacyXls"\)\)/.test(files), ".xls 给与对话框路径同一句「暂不支持旧格式」提示（G6）");
  assert(/pathOutsideScope/.test(files), "其余不在 fs scope 内的类型给可行动的中文提示");
  assert(/pathOutsideScope/.test(src("../src/i18n/zh-CN.ts")) && /pathOutsideScope/.test(src("../src/i18n/en-US.ts")), "pathOutsideScope 双语文案齐备");
}

/* ---------- ⑧ 源码断言：网格撤销/重做快捷键接管 + Ctrl+D 单撤销单元 ---------- */

function testUndoShortcut() {
  const app = src("../src/App.tsx");
  assert(/const isUndo = key === "z" && !e\.shiftKey;/.test(app) && /const isRedo = key === "y" \|\| \(key === "z" && e\.shiftKey\);/.test(app), "应用层接管 Cmd/Ctrl+Z 与 Ctrl+Y / Cmd/Ctrl+Shift+Z（⑧：Univer 的 undo 快捷键要求编辑器焦点，网格里会静默无效）");
  assert(/if \(e\.defaultPrevented\) return;/.test(app), "Univer 已处理过的按键不重复撤销（焦点在工具栏按钮时只回退一步）");
  assert(/target\.dataset\?\.uComp === "editor"/.test(app), "编辑器元素聚焦时不接管（单元格编辑/公式栏撤销走引擎自己的路径）");
  assert(/isCellEditing\?\.\(\)\) return;/.test(app), "单元格编辑中不接管撤销");
  assert(/if \(isUndo\) void getAPI\(\)\.undo\(\);\s*else void getAPI\(\)\.redo\(\);/.test(app), "网格撤销/重做与工具栏按钮同走 facade undo/redo（⑧ 实证可用路径）");
  // Ctrl+D 填充保持一个撤销分组（runUndoGrouped 包住写入循环）
  assert(/runUndoGrouped\(\(\) => \{[\s\S]{0,400}target\.setFormula\(shiftFormula\(f, i, 0\)\)/.test(app), "Ctrl+D 填充写入包在 runUndoGrouped（一次按键整组回退）");
  assert(/undoProbe/.test(app), "dev 钩子保留 undoProbe（撤销栈诊断/自动化测试用）");
  // 第二批根因修复：Univer 原生 CopyDownShortcutItem（同键位、window 捕获阶段、不看
  // defaultPrevented）会独立再记一个撤销单元 → 用同绑定的更高优先级快捷项顶掉（NilCommand）
  const univer = src("../src/univer.ts");
  assert(/IShortcutService/.test(univer) && /KeyCode\.D \| MetaKeys\.CTRL_COMMAND/.test(univer), "initUniver 屏蔽 Univer 原生 Cmd/Ctrl+D 填充快捷键（同绑定高优先级快捷项）");
  assert(/id: "nil"/.test(univer) && /priority: \d+/.test(univer), "屏蔽快捷项指向空命令 NilCommand 且优先级高于原生项（原生项无 priority=0）");
}

/* ---------- 批二③ 源码断言：window.prompt 全面下线（appPrompt） ---------- */

async function testAppPrompt() {
  // 无宿主时退回原生 prompt：Node 里没有 window，必须 resolve(null)（= 取消），绝不能挂起
  const r = await appPrompt("输入点什么？");
  assert(r === null, "无宿主环境 appPrompt resolve(null)（不挂起、不造值）");

  // 宿主注册后：请求进宿主、resolve 生效、并发请求排队（先来先答）
  type Req = { message: string; resolve: (v: string | null) => void };
  const received: Req[] = [];
  setPromptHost((req) => received.push(req as Req));
  const p1 = appPrompt("第一问", { defaultValue: "甲" });
  const p2 = appPrompt("第二问");
  await new Promise((r) => setTimeout(r, 0));
  assert(received.length === 2, "两次 appPrompt 都送达宿主（并发排队）");
  assert(received[0].message === "第一问", "先问的先显示（队列顺序）");
  received[0].resolve("改好的名字");
  received[1].resolve(null);
  assert((await p1) === "改好的名字" && (await p2) === null, "宿主 resolve 后各调用点拿到各自的值（null=取消）");
  setPromptHost(null);

  const app = src("../src/App.tsx");
  assert(/setPromptHost\(\(req\) => \{/.test(app), "App 注册 appPrompt 宿主（与 appConfirm 同一套宿主模式）");
  assert(/promptQueueRef\.current\.push\(req\)/.test(app), "并发输入请求排队（先挂起的 Promise 不会被饿死）");
  assert(/promptGate && \([\s\S]{0,200}modal-mask/.test(app), "App 渲染输入弹窗（modal-mask + modal-input + 取消/确认）");
  assert(/settlePrompt\(null\)/.test(app) && /settlePrompt\(promptInputRef\.current\?\.value/.test(app), "点遮罩/取消/Esc = resolve(null)，确认 = 输入框当前值");
  assert(/isComposing/.test(app), "中文输入法选词回车不当确认（isComposing 跳过）");

  const files = ["src/features/ops.ts", "src/modals/PagesPanel.tsx"];
  for (const f of files) {
    const s = src("../" + f);
    assert(!/window\.prompt\s*\(/.test(s), `${f} 不再直接调 window.prompt（批二③：WebView2 不支持，静默返回 null）`);
    assert(/await appPrompt\(/.test(s), `${f} 改走 await appPrompt（null=取消语义保留）`);
  }
}

/* ---------- 批二② 源码断言：PageOverlay 删页面挂确认 ---------- */

function testPageDeleteConfirm() {
  const s = src("../src/PageOverlay.tsx");
  assert(!/onClick=\{onDelete\}/.test(s), "PageOverlay 删除按钮不再直接删（批二②：直删无确认）");
  assert(/await appConfirm\(tf\("overlay\.deletePageConfirm"/.test(s) && /\{ danger: true \}/.test(s), "删页面走 await appConfirm + danger 红色确认键（与其他删操作风格一致）");
  const zh = src("../src/i18n/zh-CN.ts");
  const en = src("../src/i18n/en-US.ts");
  assert(/deletePageConfirm: "删除页面「\{name\}」？删除后不可恢复。"/.test(zh), "zh-CN 有 overlay.deletePageConfirm（不可恢复提示）");
  assert(/deletePageConfirm: "Delete the page/.test(en), "en-US 有 overlay.deletePageConfirm");
}

/* ---------- i18n：确认弹窗的缺省按钮文案 ---------- */

function testI18nKeys() {
  setLangPref("zh-CN");
  const zh = src("../src/i18n/zh-CN.ts");
  const en = src("../src/i18n/en-US.ts");
  assert(/confirm: "确认"/.test(zh), "zh-CN 有 common.confirm（确认弹窗缺省确认键）");
  assert(/confirm: "/.test(en), "en-US 有 common.confirm");
  // appPrompt 的页面改名文案双语文案齐备（批二③）
  assert(/renamePrompt: "把页面「\{name\}」的标题改为："s/.test(zh) || /renamePrompt: "把页面「\{name\}」的标题改为："/.test(zh), "zh-CN 有 pages.renamePrompt");
  assert(/renamePrompt: "Rename the page/.test(en), "en-US 有 pages.renamePrompt");
}

async function main() {
  testI18nKeys();
  await testAppConfirm();
  testNoWindowConfirm();
  testFsScopeGuard();
  testUndoShortcut();
  await testAppPrompt();
  testPageDeleteConfirm();
  console.log(`\n${ok} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
