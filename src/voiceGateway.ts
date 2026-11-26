/** 语音网关客户端：录音 PCM(16k) → 服务端 VAD/ASR → 文本回调。 */
import { VOICE_START_CANCELLED } from "./voiceListener";

export interface VoiceGatewayHandlers {
  onAsr: (text: string) => void;
  onError: (msg: string) => void;
  onReady?: () => void;
}

function resampleLinear(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return input;
  const ratio = from / to;
  const len = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const si = i * ratio;
    const i0 = Math.floor(si);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = si - i0;
    out[i] = input[i0] * (1 - frac) + input[i1] * frac;
  }
  return out;
}

/** 语音网关地址：只连本机回环地址（网关也只监听 127.0.0.1）。 */
const GATEWAY_URL = "ws://127.0.0.1:8787";
/** 网关令牌的本地存储键。网关会自动签发令牌（终端打印，也存在 ~/.sheetx/voice-gateway-token），把同一个值填到这里。 */
const TOKEN_KEY = "sheetx.voice.token";

function voiceToken(): string {
  try {
    const v = localStorage.getItem(TOKEN_KEY);
    if (v) return v;
  } catch { /* 隐私模式/禁用存储：退回构建期注入的令牌 */ }
  const env = import.meta.env.VITE_SHEETX_VOICE_TOKEN;
  return typeof env === "string" ? env : "";
}

/** 设置/清除网关令牌（网关启用令牌校验时必须一致，否则握手被拒）。 */
export function setVoiceGatewayToken(token: string): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* ignore */ }
}

/** 当前是否已配置网关令牌（未配置时实时对话不发 Key、直接提示去设置页填写）。 */
export function hasVoiceGatewayToken(): boolean {
  return voiceToken().length > 0;
}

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

export class VoiceGatewayClient {
  private ws: WebSocket | null = null;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private proc: ScriptProcessorNode | null = null;
  private sink: GainNode | null = null;
  private paused = false;
  /** start() 完成之前被 stop() 调过：拿到麦克风 / 连上网关后要自己收掉，不能留在占用状态 */
  private stopped = false;

  constructor(
    private apiKey: string,
    private model: string,
    private sensitivity: "high" | "standard" | "low",
    private handlers: VoiceGatewayHandlers,
  ) {}

  async start(): Promise<void> {
    // 令牌现在默认强制（审计 5.4 收尾）：网关自动签发令牌并拒绝无令牌的连接，
    // 所以没配令牌时先不占麦克风、更不发 API Key，直接提示去哪里填。
    const token = voiceToken();
    if (!token) {
      throw new Error("语音网关令牌未设置：网关启动时会自动生成并在终端打印（也写入 ~/.sheetx/voice-gateway-token），把它填到 设置 → 智能 → 语音网关令牌 后再开实时对话");
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("当前浏览器不支持麦克风（需要 Chrome/Edge，且页面为 localhost 或 HTTPS）");
    }
    // 先确认麦克风可用，避免“网关已连、但没声音”
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e: any) {
      throw e; // 交给上层格式化（设备不存在/权限拒绝/被占用）
    }
    this.stream = stream;
    // 等用户点授权的那段时间里被停掉了（关面板 / 切到别的模式）：把刚拿到的麦克风放掉
    if (this.stopped) { this.stop(); throw new Error(VOICE_START_CANCELLED); }
    const ws = new WebSocket(`${GATEWAY_URL}?token=${encodeURIComponent(token)}`);
    this.ws = ws;
    try {
      await new Promise<void>((resolve, reject) => {
        // 连不上（网关没起 / 令牌不对 / 来源被拒）：把麦克风和半开的连接收掉，不留着录音
        const fail = (msg: string) => {
          window.clearTimeout(timer);
          try { ws.close(); } catch { /* ignore */ }
          try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
          reject(new Error(msg));
        };
        const timer = window.setTimeout(() => fail("连接语音网关超时：请先在终端运行 node voice-gateway/server.mjs"), 4000);
        ws.onopen = () => { window.clearTimeout(timer); resolve(); };
        ws.onerror = () => fail("无法连接语音网关：请先在终端运行 node voice-gateway/server.mjs（网关令牌要与 设置 → 智能 → 语音网关令牌 一致）");
      });
    } catch (e) {
      // 等待连接期间被停掉了（stop() 关掉正在连接的 socket 也会走到这里）：不算故障
      if (this.stopped) { this.stop(); throw new Error(VOICE_START_CANCELLED); }
      throw e;
    }
    if (this.stopped) { this.stop(); throw new Error(VOICE_START_CANCELLED); }
    ws.onmessage = (e) => {
      try {
        const m = JSON.parse(String(e.data));
        if (m.type === "asr" && m.text) this.handlers.onAsr(String(m.text));
        else if (m.type === "error") this.handlers.onError(String(m.message ?? "网关错误"));
        else if (m.type === "ready") this.handlers.onReady?.();
      } catch { /* ignore */ }
    };
    ws.send(JSON.stringify({ type: "config", apiKey: this.apiKey, model: this.model, sensitivity: this.sensitivity }));
    const ctx = new AudioContext();
    this.ctx = ctx;
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    this.proc = proc;
    const from = ctx.sampleRate;
    proc.onaudioprocess = (ev) => {
      if (this.paused) return;
      const input = ev.inputBuffer.getChannelData(0);
      const out = resampleLinear(input, from, 16000);
      const pcm = new Int16Array(out.length);
      for (let i = 0; i < out.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(out[i] * 32767)));
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(pcm.buffer);
    };
    // 录音节点不直接连扬声器（外放时会听到自己的声音，甚至啸叫）。
    // 但 Chrome 要求处理节点在一条通到 destination 的图上才会回调 onaudioprocess，
    // 所以中间串一个增益 0 的节点：图还是完整的，实际听不到任何声音。
    const sink = ctx.createGain();
    sink.gain.value = 0;
    this.sink = sink;
    src.connect(proc);
    proc.connect(sink);
    sink.connect(ctx.destination);
  }

  setPaused(v: boolean) { this.paused = v; }

  stop() {
    this.stopped = true;
    try { this.proc?.disconnect(); } catch { /* ignore */ }
    try { this.sink?.disconnect(); } catch { /* ignore */ }
    try { this.stream?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    try { this.ctx?.close(); } catch { /* ignore */ }
    try { this.ws?.close(); } catch { /* ignore */ }
    this.ws = null;
    this.ctx = null;
    this.stream = null;
    this.proc = null;
    this.sink = null;
  }
}
