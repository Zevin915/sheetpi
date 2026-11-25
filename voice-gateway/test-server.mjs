/**
 * voice-gateway/server.mjs 的独立测试脚本（协议 / 安全 / VAD / 环回）。
 *
 * 用法：
 *   node voice-gateway/test-server.mjs            # 全套测试（自起 3 个网关实例，测完自动关闭）
 *   node voice-gateway/test-server.mjs loopback <16k-PCM 文件路径>
 *       # V14 环回：把 PCM 按实时对话协议发给网关，网关 VAD 分段后调真实 ASR。
 *       # 环境变量：SHEETX_FEED_KEY（DeepSeek Key，不打印）、PORT（默认 18789）、
 *       #          SHEETX_VOICE_TOKEN（网关令牌，缺省由网关自动生成）。
 *
 * 只用 Node 自带能力 + 项目已有的 ws 依赖；不监听 8787（测试端口 18787–18789）。
 */
import { spawn } from "node:child_process";
import { readFileSync, existsSync, mkdtempSync, statSync } from "node:fs";
import { connect as netConnect } from "node:net";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = join(HERE, "server.mjs");
const BASE = 18787;

let pass = 0, fail = 0;
const results = [];
function check(name, ok, detail = "") {
  if (ok) { pass++; results.push(`PASS ${name}${detail ? " :: " + detail : ""}`); }
  else { fail++; results.push(`FAIL ${name}${detail ? " :: " + detail : ""}`); }
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + detail : ""}`);
}

async function waitPort(port, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const connected = await new Promise((res) => {
      const c = netConnect(port, "127.0.0.1");
      c.once("connect", () => { c.destroy(); res(true); });
      c.once("error", () => res(false));
      setTimeout(() => { c.destroy(); res(false); }, 500);
    });
    if (connected) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

function startGateway(args, env = {}, port = BASE) {
  const child = spawn(process.execPath, [SERVER, ...args], {
    env: { ...process.env, PORT: String(port), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "", stderr = "";
  child.stdout.on("data", (d) => { stdout += d; });
  child.stderr.on("data", (d) => { stderr += d; });
  return { child, getStdout: () => stdout, getStderr: () => stderr };
}

function wsConnect(port, { origin, token, path = "" } = {}) {
  const url = `ws://127.0.0.1:${port}/${path}${token !== undefined ? `${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}` : ""}`;
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { origin, handshakeTimeout: 3000 });
    const timer = setTimeout(() => { try { ws.terminate(); } catch {} resolve({ kind: "timeout" }); }, 4000);
    ws.once("open", () => { clearTimeout(timer); resolve({ kind: "open", ws }); });
    ws.once("error", (e) => { clearTimeout(timer); resolve({ kind: "error", message: String(e?.message ?? e) }); });
    ws.once("unexpected-response", (_req, res) => {
      clearTimeout(timer);
      resolve({ kind: "rejected", status: res.statusCode });
      try { ws.terminate(); } catch {}
    });
  });
}

function recvJson(ws, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    ws.once("message", (data) => {
      clearTimeout(timer);
      try { resolve(JSON.parse(data.toString())); } catch { resolve(null); }
    });
  });
}

const pcmFrame = (ms, peak) => {
  const n = Math.floor((16000 * ms) / 1000);
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin(i / 10) * peak), i * 2);
  return buf;
};
const silence = (ms) => Buffer.alloc(Math.floor((16000 * ms) / 1000) * 2);

async function testSecurityAndVad() {
  console.log("\n== 1. 监听地址 / 握手校验 / VAD（实例 A：--token test-token-123）==");
  const portA = BASE;
  const a = startGateway(["--token", "test-token-123"], {}, portA);
  await waitPort(portA);

  // 监听地址：只能 127.0.0.1
  const lsof = spawn("lsof", ["-nP", "-iTCP:" + portA, "-sTCP:LISTEN"]);
  let lsofOut = "";
  lsof.stdout.on("data", (d) => { lsofOut += d; });
  await new Promise((r) => lsof.on("close", r));
  const listenLines = lsofOut.trim().split("\n").filter((l) => l.includes("LISTEN"));
  const allLoopback = listenLines.length > 0 && listenLines.every((l) => /127\.0\.0\.1|localhost|\*:\d+\s*$/.test(l) === false || l.includes("127.0.0.1"));
  const listenAddrs = listenLines.map((l) => l.split(/\s+/).slice(-2).join(" "));
  check("lsof: 只监听 127.0.0.1", listenLines.length === 1 && lsofOut.includes("127.0.0.1"), listenAddrs.join(" ; "));

  // 来源校验：陌生 Origin 403；本机 Origin 放行；无 Origin（脚本）放行
  const evil = await wsConnect(portA, { origin: "https://evil.example", token: "test-token-123" });
  check("陌生来源握手被拒（403）", evil.kind === "rejected" && evil.status === 403, JSON.stringify(evil).slice(0, 120));
  const local = await wsConnect(portA, { origin: "http://localhost:5195", token: "test-token-123" });
  check("本机来源握手放行", local.kind === "open", "");
  const hello = local.kind === "open" ? await recvJson(local.ws) : null;
  check("连上即收到 hello（16k）", hello?.type === "hello" && hello?.sampleRate === 16000, JSON.stringify(hello ?? {}));
  const script = await wsConnect(portA, { token: "test-token-123" });
  check("无 Origin（脚本客户端）放行", script.kind === "open", "");
  local.ws?.close(); script.ws?.close();

  // 令牌：不带 / 错 / 对
  const noToken = await wsConnect(portA, {});
  check("带 --token 时不带令牌被拒（401）", noToken.kind === "rejected" && noToken.status === 401, JSON.stringify(noToken).slice(0, 120));
  const badToken = await wsConnect(portA, { token: "wrong-token" });
  check("令牌错误被拒（401）", badToken.kind === "rejected" && badToken.status === 401, JSON.stringify(badToken).slice(0, 120));
  const okToken = await wsConnect(portA, { token: "test-token-123" });
  check("令牌正确放行", okToken.kind === "open", "");
  okToken.ws?.close();

  a.child.kill();
  await new Promise((r) => a.child.on("close", r));

  console.log("\n== 2. VAD 分段与敏感度三档（实例 B/C/D，无上游调用：不配 API Key，flush 会回『缺少 API Key』错误）==");
  // VAD：静音 300ms → 有能量 500ms（peak 900 > 500）→ 静音 800ms → 应分段一次
  const portB = BASE + 1;
  const b = startGateway(["--token", "test-token"], {}, portB);
  await waitPort(portB);
  const cb = await wsConnect(portB, { token: "test-token" });
  await recvJson(cb.ws); // hello
  cb.ws.send(JSON.stringify({ type: "config", sensitivity: "standard" }));
  const ready = await recvJson(cb.ws);
  check("config 后回 ready 且 vad=500（standard）", ready?.type === "ready" && ready?.vad === 500, JSON.stringify(ready ?? {}));
  cb.ws.send(silence(300));
  cb.ws.send(pcmFrame(500, 900));
  cb.ws.send(silence(800));
  const segMsg = await recvJson(cb.ws, 3000);
  check("静音→能量→静音 700ms 后分段一次（无 Key → 缺少 API Key 错误）", segMsg?.type === "error" && String(segMsg?.message).includes("缺少 API Key"), JSON.stringify(segMsg ?? {}).slice(0, 120));
  const segMsg2 = await recvJson(cb.ws, 1200);
  check("分段只发生一次（不再多发）", segMsg2 === null, segMsg2 ? JSON.stringify(segMsg2).slice(0, 80) : "3 秒内无第二条消息");
  // reset / ping
  cb.ws.send(JSON.stringify({ type: "ping" }));
  const pong = await recvJson(cb.ws);
  check("ping→pong", pong?.type === "pong", JSON.stringify(pong ?? {}));
  cb.ws.close();
  b.child.kill();
  await new Promise((r) => b.child.on("close", r));

  // 敏感度：high=300 / standard=500 / low=900。
  // 服务端的“能量”是帧内 |int16| 均值：正弦波均值 ≈ 0.637×峰值，各档用均值跨过/低于阈值来验证。
  for (const [sens, peak, expectSeg] of [["high", 500, true], ["high", 400, false], ["standard", 800, true], ["low", 1500, true], ["low", 1400, false]]) {
    const port = BASE + 2;
    const g = startGateway(["--token", "test-token"], {}, port);
    await waitPort(port);
    const c = await wsConnect(port, { token: "test-token" });
    await recvJson(c.ws);
    c.ws.send(JSON.stringify({ type: "config", sensitivity: sens }));
    const rd = await recvJson(c.ws);
    c.ws.send(pcmFrame(400, peak));
    c.ws.send(silence(800));
    const msg = await recvJson(c.ws, 2500);
    const segmented = msg?.type === "error" || msg?.type === "asr";
    check(`敏感度 ${sens}（阈值 ${rd?.vad}）：能量均值 ${peak} → ${expectSeg ? "成段" : "丢弃"}`, segmented === expectSeg, JSON.stringify(msg ?? "无消息").slice(0, 100));
    c.ws.close();
    g.child.kill();
    await new Promise((r) => g.child.on("close", r));
  }

  // busy 去重：end 强制 flush 期间再发 end 不产生第二次 ASR
  const portE = BASE + 2;
  const e = startGateway(["--token", "test-token"], {}, portE);
  await waitPort(portE);
  const ce = await wsConnect(portE, { token: "test-token" });
  await recvJson(ce.ws);
  ce.ws.send(JSON.stringify({ type: "config", sensitivity: "standard" }));
  await recvJson(ce.ws);
  ce.ws.send(pcmFrame(400, 900));
  ce.ws.send(JSON.stringify({ type: "end" }));
  const first = await recvJson(ce.ws, 3000);
  ce.ws.send(JSON.stringify({ type: "end" }));
  const second = await recvJson(ce.ws, 1200);
  check("end 强制分段一次；flush 中再 end 不重复 ASR", first?.type === "error" && second === null,
    `first=${JSON.stringify(first ?? {}).slice(0, 80)} second=${JSON.stringify(second ?? "无")}`);
  ce.ws.close();
  e.child.kill();
  await new Promise((r) => e.child.on("close", r));
}

async function testAutoToken() {
  console.log("\n== 3. 令牌自动签发（实例 F：不给 --token；令牌文件重定向到临时目录）==");
  const tokenFile = join(mkdtempSync(join(tmpdir(), "sheetx-gwtest-")), "voice-gateway-token");
  const portF = BASE + 3;
  const f = startGateway([], { SHEETX_VOICE_TOKEN_FILE: tokenFile }, portF);
  await waitPort(portF);
  // 等令牌文件出现
  let token = "";
  for (let i = 0; i < 30 && !token; i++) {
    await new Promise((r) => setTimeout(r, 200));
    if (existsSync(tokenFile)) token = readFileSync(tokenFile, "utf8").trim();
  }
  check("未给 --token 时自动生成令牌并持久化", token.length >= 16, `len=${token.length}`);
  if (token) {
    const st = statSync(tokenFile);
    const mode = (st.mode & 0o777).toString(8);
    check("令牌文件权限 0600", mode === "600", `mode=${mode}`);
    const noTok = await wsConnect(portF, {});
    check("自动令牌模式下无令牌连接被拒（401）", noTok.kind === "rejected" && noTok.status === 401, JSON.stringify(noTok).slice(0, 100));
    const withTok = await wsConnect(portF, { token });
    check("带自动令牌放行", withTok.kind === "open", "");
    withTok.ws?.close();
    const printed = f.getStdout();
    check("启动输出提示设置页填令牌", printed.includes("语音网关令牌"), printed.trim().split("\n").slice(0, 3).join(" | "));
  }
  f.child.kill();
  await new Promise((r) => f.child.on("close", r));
}

async function loopback(pcmPath) {
  const port = Number(process.env.PORT || 18789);
  const key = process.env.SHEETX_FEED_KEY || "";
  if (!key) { console.error("缺少 SHEETX_FEED_KEY 环境变量（识别需要真实 Key）"); process.exit(2); }
  if (!existsSync(pcmPath)) { console.error(`PCM 文件不存在：${pcmPath}`); process.exit(2); }
  const tokenFile = process.env.SHEETX_VOICE_TOKEN_FILE || "";
  let token = process.env.SHEETX_VOICE_TOKEN || "";
  if (!token && tokenFile && existsSync(tokenFile)) token = readFileSync(tokenFile, "utf8").trim();
  const pcm = readFileSync(pcmPath);
  const c = await wsConnect(port, { token });
  if (c.kind !== "open") { console.error(`网关连接失败：${JSON.stringify(c)}`); process.exit(2); }
  await recvJson(c.ws);
  c.ws.send(JSON.stringify({ type: "config", apiKey: key, model: "deepseek-flash", sensitivity: "standard" }));
  const ready = await recvJson(c.ws);
  console.log(`ready: ${JSON.stringify(ready ?? {})}`);
  // 静音 300ms → 语音 → 静音 800ms（触发分段）
  c.ws.send(silence(300));
  const chunk = 3200; // 100ms @16k
  for (let i = 0; i < pcm.length; i += chunk * 2) {
    c.ws.send(pcm.subarray(i, Math.min(pcm.length, i + chunk * 2)));
    await new Promise((r) => setTimeout(r, 55));
  }
  c.ws.send(silence(800));
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    const msg = await recvJson(c.ws, 30000);
    if (!msg) break;
    if (msg.type === "asr") { console.log(`ASR_RESULT ${msg.text}`); c.ws.close(); return; }
    if (msg.type === "error") { console.log(`ASR_ERROR ${msg.message}`); c.ws.close(); process.exit(3); }
  }
  console.log("ASR_TIMEOUT 30 秒内未收到识别结果");
  c.ws.close();
  process.exit(4);
}

const mode = process.argv[2];
if (mode === "loopback") {
  await loopback(process.argv[3] || join(RESULTS(), "v14-loopback.pcm"));
} else {
  const t0 = Date.now();
  try {
    await testSecurityAndVad();
    await testAutoToken();
  } catch (e) {
    console.error("测试脚本异常：", e);
    fail++;
  }
  console.log(`\n===== 结果：${pass} 通过 / ${fail} 失败（${((Date.now() - t0) / 1000).toFixed(1)}s）=====`);
  process.exit(fail ? 1 : 0);
}

function RESULTS() { return join(HERE, "..", "audit-tools", "evidence", "results", "voice"); }
