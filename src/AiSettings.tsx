import { useEffect, useState } from "react";
import { prefsPrompt, type AiPrefs } from "./aiPrefs";
import { AGENT_SYSTEM_PROMPT } from "./agent";
import { buildAiManual } from "./aiManual";
import { setVoiceGatewayToken } from "./voiceGateway";
import { FORMULA_NAMES } from "./formulaList";
import { isTauri } from "./files";

interface Props {
  prefs: AiPrefs;
  onChange: (patch: Partial<AiPrefs>) => void;
  apiKey: string;
  onApiKey: (v: string) => void;
  hasKey: boolean;
  onForgetKey: () => void;
}

/** 设置 · 智能页签：连接、模型、交互、上下文、系统提示词、隐私 */
export function AiSettings({ prefs, onChange, apiKey, onApiKey, hasKey, onForgetKey }: Props) {
  const [showKey, setShowKey] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [gwToken, setGwToken] = useState(() => {
    try { return localStorage.getItem("sheetx.voice.token") ?? ""; } catch { return ""; }
  });
  useEffect(() => {
    const load = () => { try { setVoices(window.speechSynthesis?.getVoices?.() ?? []); } catch { /* ignore */ } };
    load();
    window.speechSynthesis?.addEventListener?.("voiceschanged", load);
    return () => window.speechSynthesis?.removeEventListener?.("voiceschanged", load);
  }, []);
  const fullPrompt = `${AGENT_SYSTEM_PROMPT}\n\n${buildAiManual(prefsPrompt(prefs), prefs.customInstructions, prefs.maxToolRounds)}`;
  return (
    <div className="ai-settings">
      <div className="pane-hint">智能助手的连接、模型、回答习惯和上下文范围。修改即时生效。</div>

      <div className="settings-group">
        <div className="settings-group-title">连接</div>
        <div className="ai-conn-row">
          <span className={"ai-conn" + (hasKey ? " on" : "")}>{hasKey ? "已连接" : "未连接"}</span>
          <span className="pref-note">
            {hasKey ? "使用 DeepSeek API Key（加密保存在本机）" : "填入 API Key 后启用助手。DeepSeek 暂未开放第三方账号登录。"}
          </span>
        </div>
        <div className="ai-key-row">
          <input
            type={showKey ? "text" : "password"}
            className="input agent-key-input"
            value={apiKey}
            onChange={(e) => onApiKey(e.target.value)}
            placeholder="DeepSeek API Key（sk-...）"
            autoComplete="off"
          />
          <button className="ai-eye" onClick={() => setShowKey((v) => !v)}>{showKey ? "隐藏" : "显示"}</button>
          <button className="ai-eye" onClick={onForgetKey} disabled={!hasKey}>清除</button>
        </div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={prefs.rememberKey} onChange={(e) => onChange({ rememberKey: e.target.checked })} />
            记住此设备（AES-GCM 加密保存）
          </label>
          <span className="pref-note">关闭后只保存在当前页面内存；公共电脑请关闭。Key 不写日志、不进对话历史。{isTauri && " 桌面版：加密密钥和密文都保存在应用自己的数据里，不经过系统钥匙串；填一次就一直记住，直到点“清除”。"}</span>
        </div>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">模型</div>
        <div className="pref-row">
          <div className="seg">
            <button className={"seg-btn" + (prefs.model === "deepseek-flash" ? " on" : "")}
              onClick={() => onChange({ model: "deepseek-flash" })}>deepseek-flash</button>
            <button className={"seg-btn" + (prefs.model === "deepseek-v4-pro" ? " on" : "")}
              onClick={() => onChange({ model: "deepseek-v4-pro" })}>deepseek-v4-pro</button>
          </div>
          <span className="pref-note">flash 更快更便宜，支持视觉；pro 适合复杂分析。默认 flash。</span>
        </div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={!!prefs.webSearch} onChange={(e) => onChange({ webSearch: e.target.checked })} />
            联网搜索与阅读链接
          </label>
          <span className="pref-note">
            打开后，遇到新闻、价格、版本这类时效性问题、或你发了链接时，AI 会自动联网搜索 / 打开链接再回答，并附上来源。
            搜索由 DeepSeek 服务端完成，不另收搜索费（只算 Token；深度搜索会多花一些）。目前仅 deepseek-flash 支持；
            也可以在聊天输入框上方随时开关。
          </span>
        </div>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">交互</div>
        <div className="pref-row">
          <span className="pref-label">工具轮数上限</span>
          <div className="seg">
            {[30, 50, 100, 500].map((n) => (
              <button key={n} className={"seg-btn" + (prefs.maxToolRounds === n ? " on" : "")}
                onClick={() => onChange({ maxToolRounds: n })}>{n}</button>
            ))}
            <input className="num-input" type="number" min={4} max={999} step={1} value={prefs.maxToolRounds}
              onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) onChange({ maxToolRounds: Math.max(4, Math.min(999, Math.round(v))) }); }}
              title="自定义 4–999" />
          </div>
          <span className="pref-note">单次任务最多调用工具轮数（4–999，可自定义）；默认 30。</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">语音唤醒词</span>
          <input className="input" style={{ maxWidth: 220 }} value={prefs.wakeWord}
            onChange={(e) => onChange({ wakeWord: e.target.value })}
            placeholder="呱呱" />
          <span className="pref-note">唤醒监听时说“{prefs.wakeWord || "呱呱"}，描述统计当前表”。名字可改。</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">语音声音</span>
          <select className="input" style={{ maxWidth: 260 }} value={prefs.voiceName}
            onChange={(e) => onChange({ voiceName: e.target.value })}>
            <option value="">自动（中文优先）</option>
            {voices.filter((v) => /zh|Chinese/i.test(`${v.lang} ${v.name}`)).map((v) => (
              <option key={v.name} value={v.name}>{v.name}（{v.lang}）</option>
            ))}
          </select>
          <span className="pref-note">声音来自系统/浏览器；没有中文声音时先装系统语音包。</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">语音识别敏感度</span>
          <div className="seg">
            {([["high", "高"], ["standard", "标准"], ["low", "低"]] as const).map(([k, label]) => (
              <button key={k} className={"seg-btn" + (prefs.voiceSensitivity === k ? " on" : "")}
                onClick={() => onChange({ voiceSensitivity: k })}>{label}</button>
            ))}
          </div>
          <span className="pref-note">高=轻声也收；低=过滤远处/环境声。对录音识别与实时对话生效。</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">语音网关令牌</span>
          <input
            type="password"
            className="input"
            style={{ maxWidth: 260 }}
            value={gwToken}
            onChange={(e) => { setGwToken(e.target.value); setVoiceGatewayToken(e.target.value.trim()); }}
            placeholder="实时对话（本机网关）需要"
            autoComplete="off"
          />
          <span className="pref-note">实时对话经本机网关（node voice-gateway/server.mjs）中转，网关默认强制令牌：启动时自动生成并在终端打印（也写入 ~/.sheetx/voice-gateway-token），把同一个值填到这里；不填则实时对话不会发送 API Key。</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">合成音色（DeepSeek TTS）</span>
          <div className="seg">
            {([["stella", "海星（女声）"], ["tide", "暗潮（男声）"]] as const).map(([k, label]) => (
              <button key={k} className={"seg-btn" + (prefs.ttsVoice === k ? " on" : "")}
                onClick={() => onChange({ ttsVoice: k })}>{label}</button>
            ))}
          </div>
          <span className="pref-note">有 API Key 时优先用 DeepSeek 语音合成（自动去 Markdown）；失败回退系统语音。</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">语速（系统语音）</span>
          <input type="range" min={0.6} max={1.4} step={0.05} value={prefs.voiceRate}
            onChange={(e) => onChange({ voiceRate: Number(e.target.value) })} />
          <span className="pref-note">{prefs.voiceRate.toFixed(2)}</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">音调</span>
          <input type="range" min={0.7} max={1.3} step={0.05} value={prefs.voicePitch}
            onChange={(e) => onChange({ voicePitch: Number(e.target.value) })} />
          <span className="pref-note">{prefs.voicePitch.toFixed(2)}</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">权限模式</span>
          <div className="seg">
            {([["ask", "问答"], ["approve", "审批"], ["auto", "自主"]] as const).map(([k, label]) => (
              <button key={k} className={"seg-btn" + (prefs.permissionMode === k ? " on" : "")}
                onClick={() => onChange({ permissionMode: k })}>{label}</button>
            ))}
          </div>
          <span className="pref-note">问答=只读；审批=写前确认；自主=自动执行（删除/保存等不可逆仍确认）。</span>
        </div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={prefs.showToolCalls} onChange={(e) => onChange({ showToolCalls: e.target.checked })} />
            显示工具调用过程
          </label>
          <span className="pref-note">关闭后工具过程折叠成一行，只显示结果与确认卡。</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">回答风格</span>
          <div className="seg">
            <button className={"seg-btn" + (prefs.replyStyle === "concise" ? " on" : "")}
              onClick={() => onChange({ replyStyle: "concise" })}>简洁</button>
            <button className={"seg-btn" + (prefs.replyStyle === "detailed" ? " on" : "")}
              onClick={() => onChange({ replyStyle: "detailed" })}>详细</button>
          </div>
        </div>
        <div className="pref-row">
          <span className="pref-label">语言</span>
          <div className="seg">
            {([["auto", "跟随输入"], ["zh", "中文"], ["en", "English"]] as const).map(([k, label]) => (
              <button key={k} className={"seg-btn" + (prefs.language === k ? " on" : "")}
                onClick={() => onChange({ language: k })}>{label}</button>
            ))}
          </div>
        </div>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">AI 伴随</div>
        <div className="pref-row">
          <span className="pref-label">触发时机</span>
          <div className="seg">
            {([["off", "关"], ["instant", "立即"], ["2s", "停留 2 秒"], ["5s", "停留 5 秒"]] as const).map(([k, label]) => (
              <button key={k} className={"seg-btn" + (prefs.companion.trigger === k ? " on" : "")}
                onClick={() => onChange({ ...prefs, companion: { ...prefs.companion, trigger: k } })}>{label}</button>
            ))}
          </div>
          <span className="pref-note">鼠标停着不动时，在旁边给一排可点的建议。点了才会调用 AI，只是停留不产生费用。</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">对哪些对象生效</span>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, max-content)", justifyContent: "start", gap: "8px 32px" }}>
            {([["chart", "图表"], ["image", "图片"], ["page", "页面"], ["range", "数据区域"], ["header", "表头"], ["button", "功能按钮"]] as const).map(([k, label]) => (
              <label key={k} className="pref-check">
                <input type="checkbox" checked={prefs.companion.objects[k]}
                  onChange={(e) => onChange({ ...prefs, companion: { ...prefs.companion, objects: { ...prefs.companion.objects, [k]: e.target.checked } } })} />
                {label}
              </label>
            ))}
          </div>
        </div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={prefs.companion.tellAi}
              onChange={(e) => onChange({ ...prefs, companion: { ...prefs.companion, tellAi: e.target.checked } })} />
            把停留位置告诉 AI
          </label>
          <span className="pref-note">打开后，你发消息时 AI 会知道鼠标最近停在哪里，“这个图表怎么改”就能对上号。关掉后浮条照常出现，只是不告诉 AI。</span>
        </div>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">上下文</div>
        <div className="pref-row">
          <span className="pref-label">默认操作域</span>
          <div className="seg">
            {([["selection", "当前选区"], ["focus", "焦点工作表"], ["sheet", "整表"]] as const).map(([k, label]) => (
              <button key={k} className={"seg-btn" + (prefs.contextScope === k ? " on" : "")}
                onClick={() => onChange({ contextScope: k })}>{label}</button>
            ))}
          </div>
          <span className="pref-note">说“这里/这块”时优先用选区；没有选区时回退到焦点工作表。</span>
        </div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={prefs.allowWholeSheet} onChange={(e) => onChange({ allowWholeSheet: e.target.checked })} />
            允许读取整表
          </label>
          <span className="pref-note">默认关闭；关闭时助手只读元数据/选区，不主动读整表。大表仍受单次 5000 格上限约束。</span>
        </div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={prefs.autoCompact} onChange={(e) => onChange({ autoCompact: e.target.checked })} />
            自动压缩历史（保留最近 {prefs.compactKeep} 条 + 摘要）
          </label>
          <span className="pref-note">达到上下文占比时压缩，压缩后重新注入系统提示词与当前时间。</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">压缩保留条数</span>
          <input className="num-input" type="number" min={2} max={50} step={1} value={prefs.compactKeep}
            onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) onChange({ compactKeep: Math.max(2, Math.min(50, Math.round(v))) }); }}
            title="压缩后保留最近 2–50 条原文" />
          <span className="pref-note">压缩后保留最近 N 条原文，其余摘要；默认 10（约最近 5 轮问答）。</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">压缩阈值</span>
          <div className="seg">
            {[50, 65, 80].map((p) => (
              <button key={p} className={"seg-btn" + (prefs.compactPercent === p ? " on" : "")}
                onClick={() => onChange({ compactPercent: p })}>{p}%</button>
            ))}
          </div>
          <span className="pref-note">按 1M 上下文估算；默认 65%。</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">摘要长度</span>
          <div className="seg">
            {[3000, 5000, 8000].map((n) => (
              <button key={n} className={"seg-btn" + (prefs.summaryMaxChars === n ? " on" : "")}
                onClick={() => onChange({ summaryMaxChars: n })}>{n} 字</button>
            ))}
          </div>
          <span className="pref-note">压缩后摘要的字数上限；3000 字能保留主要操作链，长任务可选 8000。</span>
        </div>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">系统提示词与上下文</div>
        <div className="pane-hint">
          每次请求依次发送：角色规则 → 能力手册 → 对话历史 → 用户原话 + [环境]。元数据由工具按需读取，不整表塞入。
        </div>
        <div className="pref-row" style={{ display: "block" }}>
          <span className="pref-label">用户追加指令（拼进系统提示词）</span>
          <textarea
            className="input ai-custom"
            rows={3}
            maxLength={500}
            value={prefs.customInstructions}
            onChange={(e) => onChange({ customInstructions: e.target.value })}
            placeholder="例如：我是财务，金额统一用万元；回答控制在 3 行内；不要改动公式列。"
          />
          <span className="pref-note">
            {prefs.customInstructions.length}/500 · 改完下一轮生效；越短越省 token。安全规则（确认/不编造）不可覆盖。
          </span>
        </div>
        <details className="ai-prompt-view">
          <summary>查看内置提示词（角色规则 + 能力手册 · 约 {Math.round(fullPrompt.length / 1.6).toLocaleString()} tokens）</summary>
          <pre>{fullPrompt}</pre>
        </details>
        <div className="pref-note">
          手册一次性装入全部能力（工具、元数据/字典、{FORMULA_NAMES.length} 个公式、功能索引、设置项），约 1 万 tokens（按字符数估算），占 1M 上下文的 1% 左右；内容稳定可命中前缀缓存。
        </div>
        <div className="pref-note" style={{ marginTop: 6 }}>
          元数据：<code>src/meta.ts</code>（get_context/read_range 读取）；接口文档：<code>src/commands.ts</code>（手册自动生成）；
          帮助：<code>src/help.ts</code>；偏好与追加指令：本页。
        </div>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">隐私</div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={prefs.keepHistory} onChange={(e) => onChange({ keepHistory: e.target.checked })} />
            关闭侧栏后保留对话（保存在本机）
          </label>
          <span className="pref-note">对话连同工具返回的单元格内容一起保存在本机的 IndexedDB（不上传服务器）；关闭此项后不保存、也不恢复上次对话。</span>
        </div>
        <div className="pane-hint" style={{ marginTop: 6 }}>
          数据流向：只把当前选区/结构摘要，以及工具按需读取到的单元格内容发送到 DeepSeek；Key 不写日志、不进对话历史。连接状态显示在本机，不代表 DeepSeek 账号身份。
        </div>
      </div>
    </div>
  );
}
