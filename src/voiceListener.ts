/**
 * 页面内的语音监听：麦克风 → 16k 单声道 → 按能量断句 → 每一段交给调用方去识别（DeepSeek ASR）。
 *
 * 为什么不用浏览器自带的 SpeechRecognition：在 Chrome 里它背后是浏览器厂商的云端服务（审计 5.5），
 * 而 macOS / Windows 桌面端的 WebView 里没有这个接口。现在唤醒监听、自动对话、麦克风按钮都走这里，
 * 语音只发给用户自己配置的 DeepSeek。
 *
 * 断句规则这套最早和本机语音网关一致（网关已移除）：能量超过阈值算在说话，静音满 700ms 结束一段；
 * 敏感度三档（高 / 标准 / 低）的阈值也相同。播报期间不闭麦，由 BargeDetector 做打断检测（barge-in）。
 */
export type VoiceSensitivity = "high" | "standard" | "low";

/** 静音多久结束一段 */
export const VAD_SILENCE_MS = 700;
/** 单段最长：到点强制结束，避免一直有声音时无限攒 */
export const VAD_MAX_SEGMENT_MS = 15000;
/** 短于这个时长的“语音段”当噪声丢弃（咳嗽、碰撞声） */
export const VAD_MIN_SPEECH_MS = 240;
/** 只听一句时，等这么久还没有人说话就放弃 */
export const MIC_ONE_SHOT_TIMEOUT_MS = 12000;
/** 打断检测：播报期间麦克风连续这么久“响”才算用户开口 */
export const BARGE_SUSTAIN_MS = 300;
/** 打断判定的能量阈值是普通断句阈值的几倍（播报时扬声器难免漏进麦克风一点，抬高门槛少误判） */
export const BARGE_THRESHOLD_GAIN = 2;
/** 能量判定的小块长度（毫秒）：逐样本判定太敏感，一个响一点的采样就会触发 */
const BLOCK_MS = 20;
/** 开始说话前的预录（毫秒）：免得把第一个字削掉 */
const PREROLL_MS = 120;

/** 敏感度 → 能量阈值（16 位采样的平均绝对值） */
export function vadThreshold(sensitivity: VoiceSensitivity): number {
  return sensitivity === "high" ? 300 : sensitivity === "low" ? 900 : 500;
}

/** 线性插值重采样 */
export function resampleLinear(input: Float32Array, from: number, to: number): Float32Array {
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

/** 16 位单声道 PCM → WAV（与录音识别用的格式相同） */
export function encodeWav(samples: Int16Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buffer);
  const w = (o: number, str: string) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); w(8, "WAVE");
  w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, "data"); v.setUint32(40, samples.length * 2, true);
  new Int16Array(buffer, 44).set(samples);
  return new Blob([buffer], { type: "audio/wav" });
}

export interface VadOptions {
  threshold: number;
  silenceMs?: number;
  minSpeechMs?: number;
  maxSegmentMs?: number;
  /** 输入 PCM 的采样率 */
  sampleRate?: number;
}

/**
 * 断句器（纯逻辑，可在 Node 里测）。持续喂 16k 的 16 位 PCM，每结束一段语音就交出来。
 * 一帧处理完最多结束一段；太短的（低于 minSpeechMs）直接丢掉。
 */
export class VadSegmenter {
  private readonly threshold: number;
  private readonly silenceMs: number;
  private readonly minSpeechMs: number;
  private readonly maxSegmentMs: number;
  private readonly sampleRate: number;
  private readonly blockSize: number;
  private readonly preroll: Int16Array[] = [];
  /** 正在攒的语音段（含开头那点预录） */
  private buf: Int16Array[] = [];
  private bufLen = 0;
  /** 当前段里真正算“说话”的采样数 */
  private speechLen = 0;
  /** 段内已经连续静音的采样数 */
  private silenceLen = 0;
  /** 还没凑满一个小块的采样 */
  private carry: Int16Array[] = [];
  private carryLen = 0;

  constructor(opts: VadOptions) {
    this.threshold = opts.threshold;
    this.silenceMs = opts.silenceMs ?? VAD_SILENCE_MS;
    this.minSpeechMs = opts.minSpeechMs ?? VAD_MIN_SPEECH_MS;
    this.maxSegmentMs = opts.maxSegmentMs ?? VAD_MAX_SEGMENT_MS;
    this.sampleRate = opts.sampleRate ?? 16000;
    this.blockSize = Math.max(1, Math.round(this.sampleRate * BLOCK_MS / 1000));
  }

  /** 当前是否在攒一段语音 */
  get speaking(): boolean {
    return this.bufLen > 0;
  }

  /** 丢掉正在攒的那一段（暂停或打断时用：半句话不送去识别） */
  reset(): void {
    this.buf = []; this.bufLen = 0; this.speechLen = 0; this.silenceLen = 0;
  }

  feed(pcm: Int16Array): Int16Array | null {
    if (this.carry.length) {
      this.carry.push(pcm); this.carryLen += pcm.length;
      if (this.carryLen < this.blockSize) return null;
      pcm = concat(this.carry, this.carryLen);
      this.carry = []; this.carryLen = 0;
    }
    let out: Int16Array | null = null;
    for (let off = 0; off + this.blockSize <= pcm.length; off += this.blockSize) {
      // 一帧只有几十毫秒，而结束一段需要“说话 + 静音 700ms”，所以一帧里最多结束一段
      out = this.pushBlock(pcm.subarray(off, off + this.blockSize)) ?? out;
    }
    const rest = pcm.length % this.blockSize;
    if (rest) { this.carry = [pcm.slice(pcm.length - rest)]; this.carryLen = rest; }
    return out;
  }

  /** 停止时调用：把正在攒的那一段交出来；不足最短时长返回 null */
  flush(): Int16Array | null {
    if (this.carryLen) {
      const tail = concat(this.carry, this.carryLen);
      this.carry = []; this.carryLen = 0;
      const r = this.feed(tail);
      if (r) return r;
    }
    if (!this.bufLen) return null;
    const seg = concat(this.buf, this.bufLen);
    const speech = this.speechLen;
    this.reset();
    return speech >= this.minSpeech() ? seg : null;
  }

  private minSpeech(): number {
    return Math.round(this.sampleRate * this.minSpeechMs / 1000);
  }

  /** 处理一个完整的小块；如果这一块让当前段结束，返回这段语音（太短的丢掉，返回 null） */
  private pushBlock(block: Int16Array): Int16Array | null {
    let sum = 0;
    for (let i = 0; i < block.length; i++) sum += Math.abs(block[i]);
    const isSpeech = sum / block.length > this.threshold;

    if (!this.bufLen) {
      // 还没开始说话：只记一点预录，免得把第一个字削掉
      if (!isSpeech) {
        this.preroll.push(block);
        while (this.preroll.length * this.blockSize > Math.round(this.sampleRate * PREROLL_MS / 1000)) this.preroll.shift();
        return null;
      }
      this.buf = this.preroll.splice(0);
      this.bufLen = 0; this.speechLen = 0; this.silenceLen = 0;
      for (const b of this.buf) this.bufLen += b.length;
    }

    this.buf.push(block);
    this.bufLen += block.length;
    if (isSpeech) { this.speechLen += block.length; this.silenceLen = 0; }
    else this.silenceLen += block.length;

    const tooLong = this.bufLen >= Math.round(this.sampleRate * this.maxSegmentMs / 1000);
    const endedBySilence = this.silenceLen >= Math.round(this.sampleRate * this.silenceMs / 1000);
    if (!tooLong && !endedBySilence) return null;
    const seg = concat(this.buf, this.bufLen);
    const speech = this.speechLen;
    this.reset();
    return speech >= this.minSpeech() ? seg : null;
  }
}

function concat(parts: Int16Array[], len: number): Int16Array {
  const out = new Int16Array(len);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

/**
 * 打断检测（barge-in，纯逻辑，可在 Node 里测）。播报期间麦克风照常采集，用更高的能量门槛盯着：
 * 连续 BARGE_SUSTAIN_MS 这么久都“响”才算用户在开口（扬声器漏进麦克风的是持续小声，短暂一声响不算）。
 */
export class BargeDetector {
  private readonly threshold: number;
  private readonly sustainMs: number;
  /** 已布防 */
  private armed = false;
  /** 这一轮已经报过“用户开口”：报过之后要重新 arm 才会再报 */
  private fired = false;
  /** 累计连续响的时长（毫秒），中间出现一帧不响就清零 */
  private loudMs = 0;

  constructor(threshold: number, sustainMs: number = BARGE_SUSTAIN_MS) {
    this.threshold = threshold;
    this.sustainMs = sustainMs;
  }

  /** 已布防，而且这一轮还没报过 */
  get active(): boolean { return this.armed && !this.fired; }

  /** 开始盯着：清空连续响的计时和“已报过”标记 */
  arm(): void {
    this.armed = true;
    this.fired = false;
    this.loudMs = 0;
  }

  disarm(): void {
    this.armed = false;
    this.loudMs = 0;
  }

  /** 喂一帧 PCM；返回 true 表示这一帧判定“用户开口”（每次 arm 之后最多报一次） */
  feed(pcm: Int16Array, sampleRate = 16000): boolean {
    if (!this.armed || this.fired || !pcm.length || !(sampleRate > 0)) return false;
    let sum = 0;
    for (let i = 0; i < pcm.length; i++) sum += Math.abs(pcm[i]);
    if (sum / pcm.length <= this.threshold) {
      // 一帧不响：连续计时清零
      this.loudMs = 0;
      return false;
    }
    this.loudMs += pcm.length / sampleRate * 1000;
    if (this.loudMs < this.sustainMs) return false;
    this.fired = true;
    this.loudMs = 0;
    return true;
  }
}

export interface VoiceListenerHandlers {
  /** 一段语音结束，交给调用方去识别 */
  onSegment: (wav: Blob) => void;
  /** 打断检测布防期间（播报中）检测到用户开口 */
  onSpeechStart?: () => void;
}

/**
 * 麦克风监听器。start() 申请麦克风并开始断句；setPaused(true) 暂停（处理期间避免听到自己）；
 * setBargeGuard(true) 布防打断检测（播报期间不闭麦，用户开口即触发 onSpeechStart）；stop() 释放麦克风。
 */
/** 启动途中被 stop() 打断时抛的错误：不是故障，界面不用提示 */
export const VOICE_START_CANCELLED = "VOICE_START_CANCELLED";

export class VoiceListener {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private proc: ScriptProcessorNode | null = null;
  private seg: VadSegmenter | null = null;
  /** 打断检测：播报期间布防，阈值取普通断句的几倍，避免把扬声器漏音当成人声 */
  private readonly barge: BargeDetector;
  private paused = false;
  private running = false;
  /** start() 完成之前被 stop() 调过：拿到麦克风后要自己收掉，不能留在占用状态 */
  private stopped = false;
  /** 音频上下文还没被用户手势解锁时挂着的事件：点一下页面 / 按一下键就恢复 */
  private unlock: (() => void) | null = null;

  constructor(private sensitivity: VoiceSensitivity, private handlers: VoiceListenerHandlers) {
    this.barge = new BargeDetector(vadThreshold(sensitivity) * BARGE_THRESHOLD_GAIN);
  }

  get active(): boolean { return this.running; }

  async start(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("当前浏览器不支持麦克风 API（getUserMedia）");
    // 回声消除 + 噪声抑制；不开自动增益
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    this.stream = stream;
    // 等用户点授权的那段时间里被停掉了（再点一下按钮、关面板、切到别的模式）：把刚拿到的麦克风放掉
    if (this.stopped) { this.release(); throw new Error(VOICE_START_CANCELLED); }
    const ctx = new AudioContext();
    this.ctx = ctx;
    // 浏览器要求音频上下文由用户手势“解锁”；它要还是挂起的就主动恢复一次（与提示音的做法一致）
    if (ctx.state === "suspended") {
      const p = ctx.resume?.();
      p?.catch(() => undefined);
      // 还没解锁的话（比如刷新后用户还没点过页面）：下一次点击 / 按键时再恢复，
      // 否则监听着却永远收不到声音，界面上也看不出来
      const unlock = () => {
        this.clearUnlock();
        const r = ctx.resume?.();
        r?.catch(() => undefined);
      };
      this.unlock = unlock;
      window.addEventListener("pointerdown", unlock);
      window.addEventListener("keydown", unlock);
    }
    this.seg = new VadSegmenter({ threshold: vadThreshold(this.sensitivity) });
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    this.proc = proc;
    const from = ctx.sampleRate;
    const seg = this.seg;
    proc.onaudioprocess = (ev) => {
      if (this.paused) return;
      const input = ev.inputBuffer.getChannelData(0);
      const out = resampleLinear(input, from, 16000);
      const pcm = new Int16Array(out.length);
      for (let i = 0; i < out.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(out[i] * 32767)));
      const segPcm = seg.feed(pcm);
      if (segPcm) this.handlers.onSegment(encodeWav(segPcm, 16000));
      if (this.barge.feed(pcm)) this.handlers.onSpeechStart?.();
    };
    // 录音节点不直接连扬声器（会听到自己的声音）；用零增益节点保证 ScriptProcessor 持续回调
    const sink = ctx.createGain();
    sink.gain.value = 0;
    src.connect(proc);
    proc.connect(sink);
    sink.connect(ctx.destination);
    this.running = true;
  }

  /** 暂停 / 恢复。暂停时丢掉正在攒的半句（那是被播报打断的，不送去识别） */
  setPaused(p: boolean): void {
    this.paused = p;
    if (p) this.seg?.reset();
  }

  get isPaused(): boolean { return this.paused; }

  /** 打断检测布防 / 撤防：播报期间布防，检测到用户开口触发 onSpeechStart */
  setBargeGuard(on: boolean): void {
    if (on) this.barge.arm();
    else this.barge.disarm();
  }

  stop(): void {
    this.running = false;
    this.stopped = true;
    this.clearUnlock();
    this.release();
  }

  private clearUnlock(): void {
    if (!this.unlock) return;
    window.removeEventListener("pointerdown", this.unlock);
    window.removeEventListener("keydown", this.unlock);
    this.unlock = null;
  }

  /** 放掉麦克风、音频上下文和录音节点 */
  private release(): void {
    const proc = this.proc, stream = this.stream, ctx = this.ctx;
    this.proc = null; this.stream = null; this.ctx = null; this.seg = null;
    try { proc?.disconnect(); } catch { /* ignore */ }
    try { stream?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    try { if (ctx && ctx.state !== "closed") ctx.close().catch(() => undefined); } catch { /* ignore */ }
  }
}
