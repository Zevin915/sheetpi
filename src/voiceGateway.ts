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

export class VoiceGatewayClient {
  private ws: WebSocket | null = null;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private proc: ScriptProcessorNode | null = null;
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
    const ws = new WebSocket("ws://localhost:8787");
    this.ws = ws;
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("连接语音网关超时：请先在终端运行 node voice-gateway/server.mjs")), 4000);
      ws.onopen = () => { window.clearTimeout(timer); resolve(); };
      ws.onerror = () => { window.clearTimeout(timer); reject(new Error("无法连接语音网关：请先在终端运行 node voice-gateway/server.mjs")); };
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
    src.connect(proc);
    proc.connect(ctx.destination);
  }

  setPaused(v: boolean) { this.paused = v; }

  stop() {
    try { this.proc?.disconnect(); } catch { /* ignore */ }
    try { this.stream?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    try { this.ctx?.close(); } catch { /* ignore */ }
    try { this.ws?.close(); } catch { /* ignore */ }
    this.ws = null;
    this.ctx = null;
    this.stream = null;
    this.proc = null;
  }
}
