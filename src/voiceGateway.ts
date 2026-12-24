/**
 * 语音的文本处理（纯逻辑）：自动对话 / 实时对话的最低限度过滤、唤醒词匹配。
 * 文件名是历史遗留：这里原来还有一个连本机语音网关的客户端，2026-11-30 起实时对话改走页面内监听
 * （voiceListener.ts），网关和网关令牌都移除了。
 */
const PUNCT_RE = /[。！!?？，,、；;：:.\s“”‘’"'（）()【】\[\]~～—…·]/g;
const FILLER_RE = /那个|这个|就是|就是说|然后|所以|嗯嗯+|嗯|呃呃+|呃|啊啊+|啊|哦哦+|哦|噢|喔|唉|诶|欸|呀|哟|嘛|呗|啦|咯|喽|唔/g;

/**
 * 自动对话/语音输入的最低限度过滤（审计 5.7 的无争议部分）：
 * 空白、只有标点、只有语气词（嗯/啊/哦/呃/那个/就是…）、只有唤醒词的识别结果不发送。
 * 不做“是不是指令”的语义判断。
 */
export function isVoiceNoise(text: string, wakeWord = "呱呱"): boolean {
  const t = String(text ?? "").trim();
  if (!t) return true;
  const stripped = t.replace(PUNCT_RE, "");
  if (!stripped) return true; // 只剩标点/空白
  const word = String(wakeWord ?? "").trim().replace(PUNCT_RE, "");
  if (word && stripped === word) return true; // 只有唤醒词
  const rest = stripped.replace(FILLER_RE, "");
  return rest.length === 0; // 只剩语气词组合
}

/* ---------------- 唤醒词匹配 ---------------- */

/** 叠字唤醒词被识别成一个字时的样子（“呱呱”→“呱”）；不是叠字返回空串 */
export function collapseRepeat(word: string): string {
  const w = String(word ?? "").trim();
  return w.length >= 2 && [...w].every((ch) => ch === w[0]) ? w[0] : "";
}

/** 候选末尾多出的语气字（“呱呱啊”“卦卦嗯”） */
const WAKE_TAIL = /[啊呀哎哦嗯哪啦嘛]{1,2}$/;

/**
 * 把模型给出的“唤醒词可能被识别成哪些写法”整理成干净列表。
 * 只接受 JSON 字符串数组（提示词里要求只输出数组）：解析不了就返回空列表，只按字面匹配——
 * 自由文本里的解释（“抱歉，我不知道”）不能被当成候选，否则会变成误触发。
 * 每个候选只留汉字和字母，去掉原词，1–6 个字，最多 12 个。
 *
 * 两处不依赖模型自觉的整理：
 *  - 换过字的叠字再补一个塌成单字的版本（“卦卦”→“卦”）：实测“呱呱”最常被写成一个字（呱 / 卦），
 *    模型不一定每次都列全；
 *  - 原词不是叠字时（“小简”）不要单字候选：面太宽，任何以这个字开头的话都会被当成唤醒。
 */
export function parseWakeVariants(text: string, wakeWord: string): string[] {
  const word = String(wakeWord ?? "").trim();
  const raw = String(text ?? "");
  const a = raw.indexOf("["), b = raw.lastIndexOf("]");
  if (a < 0 || b <= a) return [];
  let arr: any = null;
  try { arr = JSON.parse(raw.slice(a, b + 1)); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  const allowSingle = !!collapseRepeat(word);
  const clean: string[] = [];
  const push = (s: string) => {
    if (!s || s === word || s.length > 6 || (s.length < 2 && !allowSingle) || clean.includes(s)) return;
    clean.push(s);
  };
  for (const item of arr) {
    const s = String(item ?? "").replace(/[^\u4e00-\u9fffA-Za-z]/g, "");
    if (!s) continue;
    const head = s.replace(WAKE_TAIL, "");
    push(head);
    push(collapseRepeat(head));
    if (head !== s) push(s);
  }
  // 名额先给不带语气词的，再给带的
  const core = clean.filter((s) => !WAKE_TAIL.test(s));
  const withTail = clean.filter((s) => WAKE_TAIL.test(s));
  return [...core, ...withTail].slice(0, 12);
}

const WAKE_SEP = /^[\s，,。.！!？?：:、…~～\-]+/;
const WAKE_PARTICLE = /^[啊呀哎哦嗯哪啦嘛]{1,2}/;

/**
 * 唤醒词匹配：对上了返回唤醒词后面的指令（只说了唤醒词返回空串），没对上返回 null。
 * 放宽之处（语音识别偶尔会把唤醒词写错）：
 *  - 后面多出语气词或标点（“呱呱啊！描述统计当前表”）
 *  - 叠字被识别成一个字（“呱呱”→“呱”）
 *  - 同音、近音的写法（variants，由 parseWakeVariants 整理）
 * 候选按长度从长到短试，免得“呱”抢先匹配掉“呱呱”。
 */
export function matchWakeWord(text: string, wakeWord: string, variants: string[] = []): string | null {
  const t = String(text ?? "").trim();
  const word = String(wakeWord ?? "").trim();
  if (!t || !word) return null;
  const cands = [...new Set([word, ...(variants ?? []), collapseRepeat(word)].filter((x): x is string => !!x))];
  cands.sort((a, b) => b.length - a.length);
  for (const c of cands) {
    if (!t.startsWith(c)) continue;
    return t.slice(c.length).replace(WAKE_SEP, "").replace(WAKE_PARTICLE, "").replace(WAKE_SEP, "").trim();
  }
  return null;
}

/* ---------------- 语音面板口令（Ask3，2026-12-24） ---------------- */

export type VoiceUiCommand = "hide" | "show";

/**
 * 语音控制面板的口令匹配（纯函数）：在 handleHeard 最前面检查，命中直接本地开合语音面板，
 * 不进模型上下文（不耗 token、不污染对话历史）。
 * 中文：隐藏面板 / 收起面板 / 最小化面板 → hide；展开面板 / 显示面板 / 打开面板 → show；
 * 允许一个口语尾缀（吧/呀/啊/一下）。英文：hide/show (the) (voice) panel。
 * 必须含「面板」（英文 panel）才命中——“收起这个分组”“隐藏 B 列”这类真指令不误触发。
 */
export function matchVoiceUiCommand(text: string): VoiceUiCommand | null {
  const t = String(text ?? "").trim().replace(/[。！!.？?，,、；;：:\s]/g, "");
  if (!t) return null;
  if (/^(隐藏面板|收起面板|最小化面板)(吧|呀|啊|一下)?$/.test(t)) return "hide";
  if (/^(展开面板|显示面板|打开面板)(吧|呀|啊|一下)?$/.test(t)) return "show";
  const en = t.toLowerCase().replace(/[^a-z]/g, "");
  if (/^(hide|show)(thevoice|voice|the)?panel(please)?$/.test(en)) return en.startsWith("hide") ? "hide" : "show";
  return null;
}

/* ---------------- 实时对话唤醒门控（2026-12-24：人多/嘈杂不误触发） ---------------- */

export interface RealtimeGate { send: boolean; text: string; }

/**
 * 实时对话唤醒门控（纯函数）：realtimeRequireWake 开启时，只有叫了唤醒词/同音变体的话才响应。
 * - 关：原样放行（现状，听什么都答）；
 * - 开且句首叫了唤醒词：剥掉唤醒词发余下部分（matchWakeWord，与唤醒模式同一套宽容匹配）；
 * - 开且唤醒词出现在句中/句尾：去掉那一次出现，其余照发；
 * - 开且没叫：丢弃（旁人闲聊不触发、也不打断 AI 正在做的事）；
 * - 剥完为空（只叫了名字）→ 丢弃；isVoiceNoise 在上游已经丢过“只有唤醒词”的段，这里兜底。
 * handleHeard 里的顺序约定：面板口令 → 近音纠正 → 确认/选项分支（不受门控：提示语就是让用户直接说）
 * → isVoiceNoise 噪声过滤 → 本门控（仅 realtime）→ 打断/发送。
 */
export function gateRealtimeHeard(text: string, requireWake: boolean, wakeWord: string, variants: string[] = []): RealtimeGate {
  if (!requireWake) return { send: true, text };
  const word = String(wakeWord ?? "").trim();
  const cands = [...new Set([word, ...(variants ?? []), collapseRepeat(word)].filter((x): x is string => !!x && x.length > 0))]
    .sort((a, b) => b.length - a.length);
  if (!cands.length) return { send: true, text };   // 没有可用唤醒词：门控无从谈起，放行
  // 句首：与唤醒模式同一套宽容匹配（同音写法、叠字塌成单字、多出语气词）
  const rest = matchWakeWord(text, word, variants);
  if (rest !== null) {
    const trimmed = rest.trim();
    return trimmed ? { send: true, text: trimmed } : { send: false, text: "" };
  }
  // 句中/句尾出现唤醒词：去掉那一次出现（最长候选优先），其余照发
  for (const c of cands) {
    const idx = text.indexOf(c);
    if (idx >= 0) {
      const remainder = (text.slice(0, idx) + " " + text.slice(idx + c.length)).trim();
      return remainder ? { send: true, text: remainder } : { send: false, text: "" };
    }
  }
  return { send: false, text: "" };
}
