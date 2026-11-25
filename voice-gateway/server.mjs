/**
 * SheetX 语音网关（P2）：WebSocket 实时语音管线。
 * 前端发送 16k/16bit 单声道 PCM → 能量 VAD 分段 → DeepSeek ASR → 文本回传。
 *
 * 运行：node voice-gateway/server.mjs                 （默认 ws://127.0.0.1:8787）
 * 依赖：ws；Node 18+（fetch/FormData）。
 *
 * 安全：只监听本机回环地址；浏览器来源必须是本机 dev server 或 Tauri 壳；
 * 令牌默认强制（审计 5.4 收尾）：没有提供 --token / SHEETX_VOICE_TOKEN 时自动生成一个
 * 随机令牌，持久化到 ~/.sheetx/voice-gateway-token（0600，已存在则复用），启动时打印一次；
 * 不带令牌或令牌不对的连接一律在握手阶段 401。前端在 设置 → 智能 → 语音网关令牌 里
 * 填同一个值（localStorage: sheetx.voice.token；构建期可用 VITE_SHEETX_VOICE_TOKEN）。
 * 令牌文件路径可用环境变量 SHEETX_VOICE_TOKEN_FILE 覆盖（测试用）。
 */
import { WebSocketServer } from "ws";
import WebSocket from "ws";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const PORT = Number(process.env.PORT || 8787);
// 只监听本机：原来的 0.0.0.0 会让局域网里的任何设备都能连上并借走 API Key
const HOST = process.env.HOST || "127.0.0.1";
const tokenArg = process.argv.indexOf("--token");
const TOKEN_FILE = process.env.SHEETX_VOICE_TOKEN_FILE || join(homedir(), ".sheetx", "voice-gateway-token");

/** 令牌来源：--token > SHEETX_VOICE_TOKEN > 令牌文件（没有就自动生成并落盘）。 */
function loadOrCreateToken() {
  const fromArg = tokenArg > 0 ? String(process.argv[tokenArg + 1] ?? "").trim() : "";
  if (fromArg) return fromArg;
  const fromEnv = String(process.env.SHEETX_VOICE_TOKEN ?? "").trim();
  if (fromEnv) return fromEnv;
  try {
    if (existsSync(TOKEN_FILE)) {
      const saved = readFileSync(TOKEN_FILE, "utf8").trim();
      if (saved) return saved;
    }
    const token = randomBytes(24).toString("base64url");
    mkdirSync(dirname(TOKEN_FILE), { recursive: true });
    writeFileSync(TOKEN_FILE, `${token}\n`, { mode: 0o600 });
    try { chmodSync(TOKEN_FILE, 0o600); } catch { /* umask 已够小则忽略 */ }
    console.log(`[voice-gateway] 已自动生成网关令牌 → ${TOKEN_FILE}`);
    console.log(`[voice-gateway] 令牌：${token}`);
    console.log(`[voice-gateway] 请把它填到 SheetX 的 设置 → 智能 → 语音网关令牌`);
    return token;
  } catch (e) {
    console.error(`[voice-gateway] 令牌不可用（${e?.message ?? e}）；本次启动将拒绝所有连接。`);
    return "";
  }
}
const TOKEN = loadOrCreateToken();

// 允许的来源：本机 dev server / 预览、Tauri 壳的自定义协议；没有 Origin 的是非浏览器客户端
const ALLOWED_ORIGINS = [
  /^https?:\/\/localhost(:\d+)?$/i,
  /^https?:\/\/127\.0\.0\.1(:\d+)?$/,
  /^https?:\/\/\[::1\](:\d+)?$/,
  /^https?:\/\/tauri\.localhost(:\d+)?$/i,
  /^tauri:\/\/localhost$/i,
];
const TTS_SAMPLE_RATE = 24000;
const VAD_ENERGY = 500;
const MIN_SPEECH_MS = 200;
const SILENCE_MS = 700;

function allowedOrigin(origin) {
  if (!origin) return true; // 脚本 / 桌面壳直接连（不带 Origin）
  return ALLOWED_ORIGINS.some((re) => re.test(origin));
}

function tokenFromUrl(url) {
  try { return new URL(url, "ws://127.0.0.1").searchParams.get("token") ?? ""; } catch { return ""; }
}

/** 握手校验：来源不合法 403，没带令牌/令牌不对 401（令牌默认强制）。返回 [ok, code, message]。 */
function verifyRequest(req) {
  if (!allowedOrigin(req.headers.origin)) return [false, 403, "Forbidden origin"];
  if (!TOKEN || tokenFromUrl(req.url) !== TOKEN) return [false, 401, "Unauthorized"];
  return [true];
}

function pcmToWav(pcm, sampleRate) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function asr(apiKey, wav) {
  const fd = new FormData();
  fd.append("file", new Blob([wav], { type: "audio/wav" }), "speech.wav");
  const res = await fetch("https://api.deepseek.com/v1/tools/asr", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: fd,
  });
  if (!res.ok) throw new Error(`ASR ${res.status}`);
  const json = await res.json();
  return String(json?.text ?? "").trim();
}

const wss = new WebSocketServer({
  host: HOST,
  port: PORT,
  verifyClient: (info, done) => {
    const [ok, code, message] = verifyRequest(info.req);
    done(ok, code, message);
  },
});
console.log(`[voice-gateway] ws://${HOST}:${PORT}${TOKEN ? "（令牌校验已启用，无令牌连接会被拒绝）" : "（警告：令牌缺失，本次拒绝所有连接）"}`);

wss.on("connection", (client) => {
  let apiKey = "";
  let model = "deepseek-flash";
  let history = [];
  let pcmChunks = [];
  let speechMs = 0;
  let silenceMs = 0;
  let busy = false;
  let vadEnergy = VAD_ENERGY;

  const send = (obj) => { try { client.send(JSON.stringify(obj)); } catch {} };

  async function flush() {
    if (busy || !pcmChunks.length) { pcmChunks = []; speechMs = 0; silenceMs = 0; return; }
    busy = true;
    const pcm = Buffer.concat(pcmChunks);
    pcmChunks = []; speechMs = 0; silenceMs = 0;
    try {
      if (!apiKey) throw new Error("缺少 API Key（前端 config 未发送）");
      const text = await asr(apiKey, pcmToWav(pcm, 16000));
      if (text) send({ type: "asr", text });
    } catch (e) {
      send({ type: "error", message: String(e?.message ?? e) });
    } finally {
      busy = false;
    }
  }

  client.on("message", async (data, isBinary) => {
    if (!isBinary) {
      let msg = null;
      try { msg = JSON.parse(data.toString()); } catch {}
      if (!msg) return;
      if (msg.type === "config") {
        apiKey = String(msg.apiKey ?? "");
        model = String(msg.model ?? model);
        const sens = String(msg.sensitivity ?? "standard");
        vadEnergy = sens === "high" ? 300 : sens === "low" ? 900 : 500;
        send({ type: "ready", vad: vadEnergy });
      } else if (msg.type === "reset") {
        history = [];
        send({ type: "reset" });
      } else if (msg.type === "end") {
        await flush();
      } else if (msg.type === "ping") {
        send({ type: "pong" });
      }
      return;
    }
    const buf = Buffer.from(data);
    const samples = Math.floor(buf.length / 2);
    if (!samples) return;
    let energy = 0;
    for (let i = 0; i < samples; i++) energy += Math.abs(buf.readInt16LE(i * 2));
    energy /= samples;
    const ms = (samples / 16000) * 1000;
    if (energy > vadEnergy) {
      speechMs += ms;
      silenceMs = 0;
      pcmChunks.push(buf);
    } else if (speechMs >= MIN_SPEECH_MS) {
      silenceMs += ms;
      pcmChunks.push(buf);
      if (silenceMs >= SILENCE_MS) await flush();
    } else {
      pcmChunks = [];
      speechMs = 0;
      silenceMs = 0;
    }
  });

  client.on("close", () => { pcmChunks = []; });
  send({ type: "hello", sampleRate: 16000 });
});
