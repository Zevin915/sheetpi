/**
 * SheetX 语音网关（P2）：WebSocket 实时语音管线。
 * 前端发送 16k/16bit 单声道 PCM → 能量 VAD 分段 → DeepSeek ASR → DeepSeek LLM → DeepSeek TTS（流式 PCM）→ 回传。
 *
 * 运行：node voice-gateway/server.mjs   （默认 ws://localhost:8787）
 * 依赖：ws；Node 18+（fetch/FormData）。
 */
import { WebSocketServer } from "ws";
import WebSocket from "ws";

const PORT = Number(process.env.PORT || 8787);
const TTS_SAMPLE_RATE = 24000;
const VAD_ENERGY = 500;
const MIN_SPEECH_MS = 200;
const SILENCE_MS = 700;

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

const wss = new WebSocketServer({ port: PORT });
console.log(`[voice-gateway] ws://localhost:${PORT}`);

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
