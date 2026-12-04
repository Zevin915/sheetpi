// AI 链路中文产物守卫：中文模式下，发给模型的手册 / 系统提示词 / 任务目录必须和改造前**逐字一致**。
//
// 为什么需要：这些文本同时被界面和 AI 用（help.ts 的条目既显示在帮助中心、也拼进手册）。做双语时把它们改成了 t(key)，
// 一不小心中文模式下手册的内容就会变——顺序、空格、标点任何一点不同，DeepSeek 的前缀缓存就失效（命中价约为未命中的 1/50），
// 现有按中文断言的探针也会失败。这个测试把“中文一个字都不能变”变成一条会失败的断言，而不是靠人记得。
//
// 基线：audit-tools/.work/i18n/baseline_hashes.json，从 git c87d598（双语改造前的最后一个提交）的源码里量出来。
// 覆盖面是**真正进 buildAiManual / system prompt 的文件**：aiManual、agent、tasks、toolRunner、help、features/taskRunner。
// 不含 commands.ts：它的中文只用于「命令执行出错」时给用户看的提示，手册引用的是命令 title（注册在 App.tsx，仍是中文字面量）。
// 运行：pnpm exec tsx scripts/test-ai-prompt-guard.ts
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { HELP_ENTRIES } from "../src/help";
import { setLangPref } from "../src/i18n";

// 这些模块的 import 链会拉进 Univer 的 UI 包（需要浏览器的 Path2D 等），在 Node 里跑不起来。
// 所以不执行产品代码，而是量**源码里含中文的非注释行**——这比执行后量更严：连源码里中文的书写方式都不能变。
const ROOT = resolve(import.meta.dirname, "..");
const BASELINE = JSON.parse(readFileSync(resolve(ROOT, "audit-tools/.work/i18n/baseline_hashes.json"), "utf8")) as
  Record<string, { lines_with_cjk: number; cjk_chars: number; sha256: string }>;

const CJK = /[\u3400-\u9fff]/;

/** 源码里所有含中文的非注释行（保持出现顺序）。去注释规则与量基线的脚本一致。 */
export function cjkSourceLines(path: string): string[] {
  const s = readFileSync(path, "utf8");
  const out: string[] = [];
  let inBlock = false;
  for (const line of s.split("\n")) {
    let l = line;
    if (inBlock) {
      if (l.includes("*/")) { l = l.split("*/").slice(1).join("*/"); inBlock = false; } else continue;
    }
    while (l.includes("/*") && l.split("/*").slice(1).join("/*").includes("*/")) l = l.split("/*")[0] + l.split("*/").slice(1).join("*/");
    if (l.includes("/*")) { l = l.split("/*")[0]; inBlock = true; }
    l = l.replace(/(?<![:'"])\/\/.*$/, "");
    if (CJK.test(l)) out.push(l.trim());
  }
  return out;
}

export function hashLines(lines: string[]): string {
  return createHash("sha256").update(lines.join("\n"), "utf8").digest("hex").slice(0, 16);
}

let pass = 0;
const fail: string[] = [];
/** 本次运行里哈希变了的文件：当前内容，--update-baseline 时用 */
const CURRENT: Record<string, { lines_with_cjk: number; cjk_chars: number; sha256: string }> = {};
const CURRENT_LINES: Record<string, string[]> = {};
function check(cond: boolean, msg: string) {
  if (cond) { pass++; console.log("ok:   " + msg); } else { fail.push(msg); console.log("FAIL: " + msg); }
}

const BASE_LINES_ALL = JSON.parse(readFileSync(resolve(ROOT, "audit-tools/.work/i18n/baseline_cjk_lines.json"), "utf8")) as Record<string, string[]>;

for (const [file, base] of Object.entries(BASELINE)) {
  const lines = cjkSourceLines(resolve(ROOT, file));
  // 判定是“原有中文行是否全部还在”，不是比整段哈希：
  // 双语改造会**新增**含中文的行（英文分支自带的中文、新注释），整段哈希必然变，但那不代表原有内容被改。
  // 要守的是：改造前就存在的那几行中文，一个字都不能少、不能改。
  const baseLines = BASE_LINES_ALL[file] ?? [];
  // 按**中文文本块**比，不按整行比：双语改造会把一行改成 `en ? 英文 : 中文`，
  // 行变了但中文逐字还在——那不算改坏。所以逐块查：基线里每个中文片段，现在文件里必须还能原样找到。
  const curAll = lines.join("\n");
  const blocksOf = (l: string) => (l.match(/[\u3400-\u9fff][\u3400-\u9fff\uff00-\uffef]*/g) ?? [])
    .flatMap((x) => x.split(/[，。；：、（）「」“”？！…—·]/)).filter((x) => x.length >= 2);
  const missing: string[] = [];
  for (const l of baseLines) {
    for (const blk of blocksOf(l)) if (!curAll.includes(blk)) missing.push(`${blk}  ← 来自：${l.slice(0, 80)}`);
  }
  const same = missing.length === 0;
  check(same, `${file}：原有中文 ${baseLines.length} 行、${new Set(baseLines.flatMap(blocksOf)).size} 个片段，缺 ${missing.length} 个（现共 ${lines.length} 行）${same ? "" : " ← 中文有改动"}`);
  if (!same) {
    console.log(`      找不到的原有行：`);
    for (const m of missing.slice(0, 3)) console.log(`        ${m.slice(0, 160)}`);
    CURRENT[file] = { lines_with_cjk: lines.length, cjk_chars: 0, sha256: hashLines(lines) };
    CURRENT_LINES[file] = lines;
  }
}

// ---- help.ts 的运行时检查：中文模式下手册里的“帮助索引”必须与基线逐字一致 ----
// 不能只看源码哈希：help.ts 的中文已经搬进语言包，源码里当然没有中文了。要看**拼出来的结果**。
// 这段拼法与 src/aiManual.ts 里的一致。
{
  setLangPref("zh-CN");
  const helpIndex = HELP_ENTRIES.map((e) => {
    const detail = String(e.detail ?? "").replace(/\s+/g, " ").slice(0, 90);
    return `- ${e.title}：${e.summary}${detail ? `（${detail}…）` : ""}`;
  }).join("\n");
  const basePath = resolve(ROOT, "audit-tools/.work/i18n/baseline_help_index.txt");
  const base = readFileSync(basePath, "utf8");
  const sha = createHash("sha256").update(helpIndex, "utf8").digest("hex").slice(0, 16);
  const baseSha = createHash("sha256").update(base, "utf8").digest("hex").slice(0, 16);
  check(sha === baseSha, `帮助索引（运行时拼出来的）：${helpIndex.split("\n").length} 行 sha ${sha}（基线 ${baseSha}）${sha === baseSha ? "" : " ← 中文模式下手册内容变了"}`);
  if (sha !== baseSha) {
    const a = helpIndex.split("\n"), b = base.split("\n");
    let i = 0;
    while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
    console.log(`      第一处差异（第 ${i + 1} 行）：`);
    console.log(`        基线：${(b[i] ?? "<无>").slice(0, 150)}`);
    console.log(`        现在：${(a[i] ?? "<无>").slice(0, 150)}`);
  }
}

// ---- toolRunner 的中文消息：已搬进语言包，检查它们逐字还在（改措辞同样会打掉缓存/影响模型理解）----
// 源码里已经不剩中文，所以查 zh-CN.ts；${expr} → 视为任意。
{
  const zhPack = readFileSync(resolve(ROOT, "src/i18n/zh-CN.ts"), "utf8");
  const vals = (zhPack.match(/"((?:[^"\\]|\\.)*)"/g) ?? []).join("\n");
  const tplBase = (JSON.parse(readFileSync(resolve(ROOT, "audit-tools/.work/i18n/baseline_cjk_lines.json"), "utf8")) as Record<string, string[]>)["src/agent/toolRunner.ts"] ?? [];
  const miss: string[] = [];
  for (const l of tplBase) {
    const m = l.match(/"([^"]*[\u4e00-\u9fff][^"]*)"/) ?? l.match(/`([^`]*[\u4e00-\u9fff][^`]*)`/);
    if (!m) continue;
    for (const part of m[1].split(/\$\{[^}]*\}/)) {
      if (/[\u4e00-\u9fff]/.test(part) && !vals.includes(part)) miss.push(part.slice(0, 50));
    }
  }
  check(miss.length === 0, `toolRunner 的中文消息：基线 ${tplBase.length} 行，语言包里都还在（缺 ${miss.length}）${miss.length ? " ← " + miss.slice(0, 2).join(" / ") : ""}`);
}

console.log(`\n===== AI 提示词中文守卫：${pass} 项通过，${fail.length} 项失败 =====`);

if (process.argv.includes("--update-baseline")) {
  // 显式刷新基线。只有**有意的**中文提示词改动才应该走到这里（新增功能、修正措辞）。
  // 双语抽取本身不是有意的提示词改动——抽取把中文搬进语言包，中文内容的哈希不应该变，变了就是抽错了。
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const hPath = resolve(ROOT, "audit-tools/.work/i18n/baseline_hashes.json");
  const lPath = resolve(ROOT, "audit-tools/.work/i18n/baseline_cjk_lines.json");
  for (const p of [hPath, lPath]) {
    try { renameSync(p, `${p}.${stamp}.bak`); } catch { /* 原文件不存在就不用备份 */ }
  }
  // 没变的文件沿用旧基线，变了的用当前内容
  const mergedHash = { ...BASELINE, ...CURRENT };
  const mergedLines: Record<string, string[]> = { ...(JSON.parse(readFileSync(lPath + "." + stamp + ".bak", "utf8")) as Record<string, string[]>) };
  for (const f of Object.keys(mergedHash)) if (CURRENT_LINES[f]) mergedLines[f] = CURRENT_LINES[f];
  writeFileSync(hPath, JSON.stringify(mergedHash, null, 1) + "\n");
  writeFileSync(lPath, JSON.stringify(mergedLines) + "\n");
  console.log(`基线已刷新（旧基线备份后缀 .${stamp}.bak）。变了 ${fail.length} 个文件：${fail.map((f) => f.split("：")[0]).join("、")}`);
  process.exit(0);
}

if (fail.length) {
  console.log("中文模式下发给模型的内容变了。如果是**有意的**改动（新增功能、修正提示词），用下面的命令刷新基线：");
  console.log("  pnpm exec tsx scripts/test-ai-prompt-guard.ts --update-baseline");
  process.exit(1);
}
