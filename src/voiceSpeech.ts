/**
 * 朗读文本的整理（纯逻辑，Node 里可测）：把一条回复洗成适合念的句子。
 * 两种念法共用同一套上限（一条消息最多念两句、120 字，多的只留在屏幕上）：
 *  - 整段念（自动对话、唤醒、麦克风按钮）：回复写完之后念，取前两句；
 *  - 按句先播（实时对话）：模型还在写，第一句一出来就先合成播放，后面的句子排进队列。
 */

/** 一条消息最多念几句 */
export const SPEAK_MAX_SENTENCES = 2;
/** 一条消息最多念多少字 */
export const SPEAK_MAX_CHARS = 120;

/** 句末标点：到这里算一句写完了（换行也算，模型有时分段写） */
const SENTENCE_END = /[。！？!?；;\n]/;

/** 去掉不适合念的东西：代码块、Markdown 符号、链接、表格竖线，压成一行 */
export function cleanForSpeech(text: string): string {
  return String(text ?? "")
    .replace(/```[\s\S]*?```/g, " 代码块 ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/^\s*[-*]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/\|/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "链接")
    .replace(/[#>*_~|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 整段念一条已经写完的回复：取前两句，最多 120 字；没有可念的内容返回空串 */
export function spokenSummary(text: string): string {
  const clean = cleanForSpeech(text);
  const parts = clean.split(/(?<=[。！？!?；;])/).filter((x) => x.trim());
  let out = parts.slice(0, SPEAK_MAX_SENTENCES).join("");
  if (out.length > SPEAK_MAX_CHARS) out = out.slice(0, SPEAK_MAX_CHARS) + "。";
  return out;
}

/**
 * 模型还在写的时候用：从 from 起找第一句已经写完的话（到句末标点为止，标点算在这句里）。
 * 返回念出来的文本和下一句的起点；句末标点还没出现返回 null（剩下的尾巴等回复写完再处理）。
 * 一句洗完什么都不剩（只有 Markdown 符号之类）就跳过它继续找。
 */
export function nextSpokenSentence(raw: string, from: number): { text: string; end: number } | null {
  for (let i = from; i < raw.length; i++) {
    if (!SENTENCE_END.test(raw[i])) continue;
    const text = cleanForSpeech(raw.slice(from, i + 1));
    if (text) return { text, end: i + 1 };
  }
  return null;
}
