/**
 * SheetPi 多语言（i18n）运行时。
 *
 * 设计：
 *  - 语言包是嵌套对象，键用点路径（"settings.title"）。中文包 zh-CN 是**类型源头**：
 *    `typeof zhCN` 推出键的联合类型，英文包用同一个类型标注 —— 英文包漏一个键、多一个键、类型不对，tsc 直接报错。
 *    所以“缺键”不需要靠事后扫描兜底，编译期就过不去。
 *  - 非 React 模块（纯函数、AI 提示词拼装）直接 import { t, tf, getLang }，读模块级当前语言。
 *  - React 组件用 useT()：语言变化时组件跟着重渲染（useSyncExternalStore 订阅）。
 *  - 切换语言：setLangPref() 写 localStorage + 通知所有订阅者；Univer 引擎语言的切换由 univer.ts 监听（不重建实例）。
 *
 * 约定：
 *  - 占位符用 {name} 形式，tf(key, { name }) 替换；两份语言包的占位符名必须一致（scripts/i18n-check.ts 校验）。
 *  - 不翻译：代码注释、单元格内容、工作表名、文件名、task id、命令 id、日志里的 action 名。
 */
import { useSyncExternalStore } from "react";
import { zhCN } from "./zh-CN";
import { enUS } from "./en-US";
import type { MessageTree } from "./types";

export type { MessageTree } from "./types";

/** 所有合法的点路径键，例如 "settings.title"。按中文包（未放宽的字面量类型）算，结构一样，只是叶子更具体 */
export type MessageKey = Paths<typeof zhCN>;
type Paths<T, P extends string = ""> = T extends string
  ? P
  : { [K in keyof T & string]: Paths<T[K], P extends "" ? K : `${P}.${K}`> }[keyof T & string];

export type Lang = "zh-CN" | "en-US";
export type LangPref = Lang | "system";

export const LANGS: { key: Lang; native: string }[] = [
  { key: "zh-CN", native: "简体中文" },
  { key: "en-US", native: "English" },
];

const LS_KEY = "sheetpi.ui.lang";

/** 从 BCP-47 语言标签解析：只有明确是英文才给 en-US，其余一律中文（与现有用户群一致，不做激进推断）。
 *  en / en-US / en-GB / en_US → en-US；zh-CN / ja-JP / 空串 → zh-CN */
export function langFromTag(tag: string | undefined | null): Lang {
  return typeof tag === "string" && /^en([-_]|$)/i.test(tag) ? "en-US" : "zh-CN";
}

/** 识别系统语言（不传 tag 就读浏览器 navigator.language） */
export function detectSystemLang(tag?: string): Lang {
  if (tag !== undefined) return langFromTag(tag);
  try {
    return langFromTag((globalThis as any).navigator?.language);
  } catch { /* 无 navigator（极少数环境）→ 中文 */ }
  return "zh-CN";
}

export function loadLangPref(): LangPref {
  try {
    const v = localStorage.getItem(LS_KEY);
    if (v === "zh-CN" || v === "en-US" || v === "system") return v;
  } catch { /* localStorage 不可用 → 默认 */ }
  return "system";
}

let pref: LangPref = loadLangPref();
let current: Lang = pref === "system" ? detectSystemLang() : pref;

const PACKS: Record<Lang, MessageTree> = { "zh-CN": zhCN, "en-US": enUS };

type Tree = { [k: string]: string | Tree };

function lookup(tree: Tree, path: string): string | undefined {
  let node: string | Tree | undefined = tree;
  for (const seg of path.split(".")) {
    if (node === undefined || typeof node === "string") return undefined;
    node = (node as Tree)[seg];
  }
  return typeof node === "string" ? node : undefined;
}

/** 当前语言 */
export function getLang(): Lang {
  return current;
}
/** 用户的语言偏好设置（含“跟随系统”） */
export function getLangPref(): LangPref {
  return pref;
}

const listeners = new Set<(lang: Lang) => void>();

export function setLangPref(next: LangPref): void {
  pref = next;
  try {
    if (next === "system") localStorage.removeItem(LS_KEY);
    else localStorage.setItem(LS_KEY, next);
  } catch { /* 存不下也照常切换，只是重启后回到跟随系统 */ }
  const resolved = next === "system" ? detectSystemLang() : next;
  if (resolved === current) return;
  current = resolved;
  try { document.documentElement.lang = current; } catch { /* 无 DOM */ }
  for (const fn of listeners) fn(current);
}

/** 订阅语言变化；返回取消订阅函数 */
export function onLangChange(fn: (lang: Lang) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** 平台判定：macOS 显示 ⌘/⇧/⌥，Windows/Linux 显示 Ctrl/Shift/Alt（Windows 测试 W8）。
 *  只认 UA 里的 Mac/iOS 字样；Node（无 navigator）按非 Mac 处理，替换成 Ctrl 形式。
 *  0.2.1 起也用于窗口布局分支（macOS 红绿灯区让位 / Windows 自绘三钮），导出复用。 */
export const IS_MAC = (() => {
  try { return /Mac|iPhone|iPad/i.test((globalThis as any).navigator?.userAgent ?? ""); } catch { return false; }
})();

/**
 * 非 macOS 平台把语言包里的快捷键修饰符符号换成平台按键：
 * ⌘⇧→Ctrl+Shift+、⌘→Ctrl+、⇧→Shift+、⌥→Alt+。
 * 语言包里本来就写了双平台说明的文案（含 "Mac" 或 "Ctrl"，如「Mac 用 ⌘，Windows 用 Ctrl」、
 * 「⌘/Ctrl + Enter」）保持原样，避免把解释性文字改坏。
 * 语言包里修饰符后面都紧跟按键字母（⌘S、⌘Enter），所以替换不会产生悬空的 "+"。
 */
export function withPlatformKeys(s: string): string {
  if (IS_MAC) return s;
  if (/Ctrl|Mac/.test(s)) return s;
  return s.replace(/⌘⇧/g, "Ctrl+Shift+").replace(/⌘/g, "Ctrl+").replace(/⇧/g, "Shift+").replace(/⌥/g, "Alt+");
}

/**
 * 取文案。key 由类型保证存在；万一运行时传了不存在的路径（动态拼接），原样返回 key，便于在界面上直接看出来。
 */
export function t(key: MessageKey): string {
  return withPlatformKeys(lookup(PACKS[current] as unknown as Tree, key) ?? key);
}

/** 取文案并替换 {name} 占位符。没给的占位符原样保留（便于发现漏传）。 */
export function tf(key: MessageKey, args: Record<string, string | number>): string {
  const s = t(key);
  return s.replace(/\{(\w+)\}/g, (m, name: string) => (name in args ? String(args[name]) : m));
}

/** 取数组型文案（语言包里值是 string[] 的键）：帮助中心的搜索关键词、按钮匹配串 */
export function tArr(key: MessageKey): string[] {
  let node: unknown = PACKS[current] as unknown;
  for (const seg of String(key).split(".")) {
    if (node === null || typeof node !== "object") return [];
    node = (node as Record<string, unknown>)[seg];
  }
  return Array.isArray(node) ? (node as string[]) : [];
}

/** 取某种语言下的文案（不看当前语言）：给“始终用某种语言输出”的场合，例如生成给模型的提示词 */
export function tIn(lang: Lang, key: MessageKey): string {
  return lookup(PACKS[lang] as unknown as Tree, key) ?? key;
}

function subscribe(cb: () => void): () => void {
  return onLangChange(() => cb());
}
function getSnapshot(): Lang {
  return current;
}

/** React：订阅语言，变化时重渲染；返回 t / tf（引用稳定，内部读模块级当前语言） */
export function useT(): { t: typeof t; tf: typeof tf; lang: Lang } {
  const lang = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { t, tf, lang };
}
