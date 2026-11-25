/** 语音网关客户端：录音 PCM(16k) → 服务端 VAD/ASR → 文本回调。 */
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
/** 网关令牌的本地存储键。启动网关时用 `--token <令牌>` 或 SHEETX_VOICE_TOKEN 指定同一个值。 */
const TOKEN_KEY = "sheetx.voice.token";

function voiceToken(): string {
  try {
    const v = localStorage.getItem(TOKEN_KEY);
    if (v) return v;
  } catch { /* 隐私模式/禁用存储：没有令牌也能连未启用校验的网关 */ }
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

export class VoiceGatewayClient {
  private ws: WebSocket | null = null;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private proc: ScriptProcessorNode | null = null;
  private sink: GainNode | null = null;
  private paused = false;

  constructor(
    private apiKey: string,
    private model: string,
    private sensitivity: "high" | "standard" | "low",
    private handlers: VoiceGatewayHandlers,
  ) {}

  async start(): Promise<void> {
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
    const token = voiceToken();
    const ws = new WebSocket(`${GATEWAY_URL}${token ? `?token=${encodeURIComponent(token)}` : ""}`);
    this.ws = ws;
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
      ws.onerror = () => fail("无法连接语音网关：请先在终端运行 node voice-gateway/server.mjs（若网关启用了令牌校验，令牌要一致）");
    });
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
