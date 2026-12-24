import { useEffect, useState } from "react";
import { prefsPrompt, defaultWakeWord, type AiPrefs } from "./aiPrefs";
import { agentSystemPrompt } from "./agent";
import { buildAiManual } from "./aiManual";
import { FORMULA_NAMES } from "./formulaList";
import { isTauri } from "./files";
import { useT } from "./i18n";

interface Props {
  prefs: AiPrefs;
  onChange: (patch: Partial<AiPrefs>) => void;
  apiKey: string;
  onApiKey: (v: string) => void;
  hasKey: boolean;
  onForgetKey: () => void;
}

/** 助手本地 API 状态行：端口/token 在 `assistant-api.json`（应用配置目录），界面只显示去哪看 */
function AssistantApiLine() {
  const { t, tf } = useT();
  const [info, setInfo] = useState<{ state: string; port: number | null; configPath: string | null } | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      import("@tauri-apps/api/core")
        .then(({ invoke }) => invoke<any>("sheetpi_assistant_api_info"))
        .then((v) => { if (alive) setInfo(v); })
        .catch(() => { /* 服务降级时命令仍在，拿不到就先空着 */ });
    };
    load();
    const timer = window.setInterval(load, 4000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);
  const running = info?.state === "running" && !!info?.port;
  return (
    <div className="pref-row">
      <span className="pref-label">{t("aiSettings.assistantApi")}</span>
      <span className="pref-note">
        {running && info?.port
          ? tf("aiSettings.assistantApiLine", { port: String(info.port), config: info.configPath || "assistant-api.json" })
          : t("aiSettings.assistantApiDown")}
        {running && <span className="pref-note" style={{ display: "block", marginTop: 2 }}>{t("aiSettings.assistantApiPurpose")}</span>}
      </span>
    </div>
  );
}

/** 设置 · 智能页签：连接、模型、交互、上下文、系统提示词、隐私 */
export function AiSettings({ prefs, onChange, apiKey, onApiKey, hasKey, onForgetKey }: Props) {
  const { t, tf, lang } = useT();
  const [showKey, setShowKey] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    const load = () => { try { setVoices(window.speechSynthesis?.getVoices?.() ?? []); } catch { /* ignore */ } };
    load();
    window.speechSynthesis?.addEventListener?.("voiceschanged", load);
    return () => window.speechSynthesis?.removeEventListener?.("voiceschanged", load);
  }, []);
  const isLocal = prefs.provider === "openai";
  const isDeepSeek = prefs.provider === "deepseek";
  // 可连接：本地只要地址和模型名非空（不要求 Key）；DeepSeek 看 Key
  const connOn = isLocal ? (!!prefs.localBaseUrl.trim() && !!prefs.localModel.trim()) : hasKey;
  const fullPrompt = `${agentSystemPrompt()}\n\n${buildAiManual(prefsPrompt(prefs), prefs.customInstructions, prefs.maxToolRounds)}`;
  return (
    <div className="ai-settings">
      <div className="pane-hint">{t("aiSettings.hint2")}</div>

      <div className="settings-group">
        <div className="settings-group-title">{t("aiSettings.grp.connection")}</div>
        <div className="ai-conn-row">
          <span className={"ai-conn" + (connOn ? " on" : "")}>{connOn ? t("aiSettings.connected") : t("aiSettings.disconnected")}</span>
          <span className="pref-note">
            {isLocal ? t("aiSettings.localConnNote") : (hasKey ? t("aiSettings.useKey") : t("aiSettings.keyHint"))}
          </span>
        </div>
        <div className="ai-key-row">
          <input
            type={showKey ? "text" : "password"}
            className="input agent-key-input"
            value={apiKey}
            onChange={(e) => onApiKey(e.target.value)}
            placeholder={isLocal ? t("aiSettings.keyPlaceholderLocal") : t("aiSettings.keyPlaceholder")}
            autoComplete="off"
          />
          <button className="ai-eye" onClick={() => setShowKey((v) => !v)}>{showKey ? t("aiSettings.hide") : t("aiSettings.show")}</button>
          <button className="ai-eye" onClick={onForgetKey} disabled={!hasKey}>{t("aiSettings.clearKeyShort")}</button>
        </div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={prefs.rememberKey} onChange={(e) => onChange({ rememberKey: e.target.checked })} />
            {t("aiSettings.remember")}
          </label>
          <span className="pref-note">{t("aiSettings.rememberNote2")}{isTauri && t("aiSettings.desktopKeyNote")}</span>
        </div>
        {/* 助手本地 API（仅桌面端有这个服务）：端口与 token 在配置文件里，界面只指引不展示 */}
        {isTauri && <AssistantApiLine />}
      </div>

      <div className="settings-group">
        <div className="settings-group-title">{t("aiSettings.grp.model")}</div>
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.providerLabel")}</span>
          <div className="seg">
            <button className={"seg-btn" + (isDeepSeek ? " on" : "")}
              onClick={() => onChange({ provider: "deepseek" })}>{t("aiSettings.providerDeepseek")}</button>
            <button className={"seg-btn" + (isLocal ? " on" : "")}
              onClick={() => onChange({ provider: "openai" })}>{t("aiSettings.providerLocal")}</button>
          </div>
        </div>
        {isDeepSeek && (
          <div className="pref-row">
            <div className="seg">
              <button className={"seg-btn" + (prefs.model === "deepseek-flash" ? " on" : "")}
                onClick={() => onChange({ model: "deepseek-flash" })}>deepseek-flash</button>
              <button className={"seg-btn" + (prefs.model === "deepseek-v4-pro" ? " on" : "")}
                onClick={() => onChange({ model: "deepseek-v4-pro" })}>deepseek-v4-pro</button>
            </div>
            <span className="pref-note">{t("aiSettings.modelNote")}</span>
          </div>
        )}
        {isLocal && (
          <>
            <div className="pref-row">
              <span className="pref-label">{t("aiSettings.localBaseUrlLabel")}</span>
              <input className="input" style={{ maxWidth: 260 }} value={prefs.localBaseUrl}
                onChange={(e) => onChange({ localBaseUrl: e.target.value })}
                placeholder={t("aiSettings.localBaseUrlPlaceholder")} spellCheck={false} />
              <span className="pref-note">{t("aiSettings.localBaseUrlNote")}</span>
            </div>
            <div className="pref-row">
              <span className="pref-label">{t("aiSettings.localModelLabel")}</span>
              <input className="input" style={{ maxWidth: 260 }} value={prefs.localModel}
                onChange={(e) => onChange({ localModel: e.target.value })}
                placeholder={t("aiSettings.localModelPlaceholder")} spellCheck={false} />
              <span className="pref-note">{t("aiSettings.localModelNote")}</span>
            </div>
            <div className="pref-row">
              <label className="pref-check">
                <input type="checkbox" checked={prefs.localVision} onChange={(e) => onChange({ localVision: e.target.checked })} />
                {t("aiSettings.localVisionLabel")}
              </label>
              <span className="pref-note">{t("aiSettings.localVisionNote")}</span>
            </div>
            <div className="pref-note">{t("aiSettings.localVoiceNote")}</div>
          </>
        )}
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={isDeepSeek && !!prefs.webSearch} disabled={!isDeepSeek} onChange={(e) => onChange({ webSearch: e.target.checked })} />
            {t("aiSettings.webSearchLabel")}
          </label>
          <span className="pref-note">
            {isLocal ? t("aiSettings.webSearchLocalNote") : t("aiSettings.webSearchNote2")}
          </span>
        </div>
      </div>


      <div className="settings-group">
        <div className="settings-group-title">{t("aiSettings.grp.sidebar")}</div>
        {/* 主人反馈（2026-12-20）：助手栏宽度档位（当前默认=宽）；拖助手左缘可自由调整 */}
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.widthLabel")}</span>
          <div className="seg">
            <button className={"seg-btn" + (prefs.agentWidthPx === 300 ? " on" : "")}
              onClick={() => onChange({ agentWidthPx: 300 })}>{t("aiSettings.widthNarrow")}</button>
            <button className={"seg-btn" + (prefs.agentWidthPx === 344 ? " on" : "")}
              onClick={() => onChange({ agentWidthPx: 344 })}>{t("aiSettings.widthStandard")}</button>
            <button className={"seg-btn" + (prefs.agentWidthPx === 392 ? " on" : "")}
              onClick={() => onChange({ agentWidthPx: 392 })}>{t("aiSettings.widthWide")}</button>
          </div>
          <span className="pref-note">{tf("aiSettings.widthNote", { n: prefs.agentWidthPx })}</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.permissionMode")}</span>
          <div className="seg">
            {([["ask", t("aiSettings.mode.ask")], ["approve", t("aiSettings.mode.approve")], ["auto", t("aiSettings.mode.auto")]] as const).map(([k, label]) => (
              <button key={k} className={"seg-btn" + (prefs.permissionMode === k ? " on" : "")}
                onClick={() => onChange({ permissionMode: k })}>{label}</button>
            ))}
          </div>
          <span className="pref-note">{t("aiSettings.permissionNote")}</span>
        </div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={prefs.showToolCalls} onChange={(e) => onChange({ showToolCalls: e.target.checked })} />
            {t("aiSettings.showToolCalls")}
          </label>
          <span className="pref-note">{t("aiSettings.showToolCallsNote")}</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.replyStyle")}</span>
          <div className="seg">
            <button className={"seg-btn" + (prefs.replyStyle === "concise" ? " on" : "")}
              onClick={() => onChange({ replyStyle: "concise" })}>{t("aiSettings.styleConcise")}</button>
            <button className={"seg-btn" + (prefs.replyStyle === "detailed" ? " on" : "")}
              onClick={() => onChange({ replyStyle: "detailed" })}>{t("aiSettings.styleDetailed")}</button>
          </div>
        </div>
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.languageLabel")}</span>
          <div className="seg">
            {([["auto", t("aiSettings.lang.auto")], ["zh", t("aiSettings.lang.zh")], ["en", "English"]] as const).map(([k, label]) => (
              <button key={k} className={"seg-btn" + (prefs.language === k ? " on" : "")}
                onClick={() => onChange({ language: k })}>{label}</button>
            ))}
          </div>
        </div>
      </div>
      <div className="settings-group">
        <div className="settings-group-title">{t("aiSettings.grp.interaction")}</div>
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.toolRounds")}</span>
          <div className="seg">
            {[30, 50, 100, 500].map((n) => (
              <button key={n} className={"seg-btn" + (prefs.maxToolRounds === n ? " on" : "")}
                onClick={() => onChange({ maxToolRounds: n })}>{n}</button>
            ))}
            <input className="num-input" type="number" min={4} max={999} step={1} value={prefs.maxToolRounds}
              onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) onChange({ maxToolRounds: Math.max(4, Math.min(999, Math.round(v))) }); }}
              title={t("aiSettings.customRange")} />
          </div>
          <span className="pref-note">{t("aiSettings.toolRoundsNote")}</span>
        </div>
      </div>


      <div className="settings-group">
        <div className="settings-group-title">{t("aiSettings.grp.voice")}</div>
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.wakeWord")}</span>
          <input className="input" style={{ maxWidth: 220 }} value={prefs.wakeWord}
            onChange={(e) => onChange({ wakeWord: e.target.value })}
            placeholder={defaultWakeWord()} />
          <span className="pref-note">{tf("aiSettings.wakeWordNote2", { word: prefs.wakeWord || defaultWakeWord() })}</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.voice")}</span>
          <select className="input" style={{ maxWidth: 260 }} value={prefs.voiceName}
            onChange={(e) => onChange({ voiceName: e.target.value })}>
            <option value="">{t("aiSettings.voiceAuto")}</option>
            {voices.filter((v) => /zh|Chinese/i.test(`${v.lang} ${v.name}`)).map((v) => (
              <option key={v.name} value={v.name}>{v.name}{lang === "en-US" ? " (" : "（"}{v.lang}{lang === "en-US" ? ")" : "）"}</option>
            ))}
          </select>
          <span className="pref-note">{isLocal ? t("aiSettings.voiceLocalNote") : t("aiSettings.voiceNote")}</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.sensitivityLabel")}</span>
          <div className="seg">
            {([["high", t("aiSettings.sensitivity.high")], ["standard", t("aiSettings.sensitivity.standard")], ["low", t("aiSettings.sensitivity.low")]] as const).map(([k, label]) => (
              <button key={k} className={"seg-btn" + (prefs.voiceSensitivity === k ? " on" : "")}
                onClick={() => onChange({ voiceSensitivity: k })}>{label}</button>
            ))}
          </div>
          <span className="pref-note">{t("aiSettings.sensitivityNote")}</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.ttsVoice")}</span>
          <div className="seg">
            {([["stella", t("aiSettings.tts.stella")], ["tide", t("aiSettings.tts.tide")]] as const).map(([k, label]) => (
              <button key={k} className={"seg-btn" + (prefs.ttsVoice === k ? " on" : "")}
                onClick={() => onChange({ ttsVoice: k })}>{label}</button>
            ))}
          </div>
          <span className="pref-note">{t("aiSettings.ttsNote")}</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.rate")}</span>
          <input type="range" min={0.6} max={1.4} step={0.05} value={prefs.voiceRate}
            onChange={(e) => onChange({ voiceRate: Number(e.target.value) })} />
          <span className="pref-note">{prefs.voiceRate.toFixed(2)}</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.pitch")}</span>
          <input type="range" min={0.7} max={1.3} step={0.05} value={prefs.voicePitch}
            onChange={(e) => onChange({ voicePitch: Number(e.target.value) })} />
          <span className="pref-note">{prefs.voicePitch.toFixed(2)}</span>
        </div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={prefs.voicePanelMinimized} onChange={(e) => onChange({ voicePanelMinimized: e.target.checked })} />
            {t("aiSettings.voicePanelMinimized")}
          </label>
          <span className="pref-note">{t("aiSettings.voicePanelMinimizedNote")}</span>
        </div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={prefs.realtimeRequireWake} onChange={(e) => onChange({ realtimeRequireWake: e.target.checked })} />
            {t("aiSettings.realtimeRequireWake")}
          </label>
          <span className="pref-note">{t("aiSettings.realtimeRequireWakeNote")}</span>
        </div>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">{t("aiSettings.grp.companion")}</div>
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.companionTrigger")}</span>
          <div className="seg">
            {([["off", t("aiSettings.companion.off")], ["instant", t("aiSettings.companion.instant")], ["2s", t("aiSettings.companion.2s")], ["5s", t("aiSettings.companion.5s")]] as const).map(([k, label]) => (
              <button key={k} className={"seg-btn" + (prefs.companion.trigger === k ? " on" : "")}
                onClick={() => onChange({ ...prefs, companion: { ...prefs.companion, trigger: k } })}>{label}</button>
            ))}
          </div>
          <span className="pref-note">{t("aiSettings.companionNote")}</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.companionObjects")}</span>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, max-content)", justifyContent: "start", gap: "8px 32px" }}>
            {([["chart", t("aiSettings.obj.chart")], ["image", t("aiSettings.obj.image")], ["page", t("aiSettings.obj.page")], ["range", t("aiSettings.obj.range")], ["header", t("aiSettings.obj.header")], ["button", t("aiSettings.obj.button")]] as const).map(([k, label]) => (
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
            {t("aiSettings.tellAi")}
          </label>
          <span className="pref-note">{t("aiSettings.tellAiNote2")}</span>
        </div>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">{t("aiSettings.grp.context")}</div>
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.contextScope")}</span>
          <div className="seg">
            {([["selection", t("aiSettings.selectionShort")], ["focus", t("aiSettings.focusSheetShort")], ["sheet", t("aiSettings.wholeSheetShort")]] as const).map(([k, label]) => (
              <button key={k} className={"seg-btn" + (prefs.contextScope === k ? " on" : "")}
                onClick={() => onChange({ contextScope: k })}>{label}</button>
            ))}
          </div>
          <span className="pref-note">{t("aiSettings.contextScopeNote")}</span>
        </div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={prefs.allowWholeSheet} onChange={(e) => onChange({ allowWholeSheet: e.target.checked })} />
            {t("aiSettings.wholeSheet")}
          </label>
          <span className="pref-note">{t("aiSettings.wholeSheetNote")}</span>
        </div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={prefs.autoCompact} onChange={(e) => onChange({ autoCompact: e.target.checked })} />
            {tf("aiSettings.autoCompactLabel", { n: prefs.compactKeep })}
          </label>
          <span className="pref-note">{t("aiSettings.autoCompactNote2")}</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.compactKeep")}</span>
          <input className="num-input" type="number" min={2} max={50} step={1} value={prefs.compactKeep}
            onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) onChange({ compactKeep: Math.max(2, Math.min(50, Math.round(v))) }); }}
            title={t("aiSettings.customCompact")} />
          <span className="pref-note">{t("aiSettings.compactKeepNote2")}</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.compactThreshold")}</span>
          <div className="seg">
            {[50, 65, 80].map((p) => (
              <button key={p} className={"seg-btn" + (prefs.compactPercent === p ? " on" : "")}
                onClick={() => onChange({ compactPercent: p })}>{p}%</button>
            ))}
          </div>
          <span className="pref-note">{t("aiSettings.compactThresholdNote")}</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">{t("aiSettings.summaryLength")}</span>
          <div className="seg">
            {[3000, 5000, 8000].map((n) => (
              <button key={n} className={"seg-btn" + (prefs.summaryMaxChars === n ? " on" : "")}
                onClick={() => onChange({ summaryMaxChars: n })}>{tf("aiSettings.charsN2", { n })}</button>
            ))}
          </div>
          <span className="pref-note">{t("aiSettings.summaryLengthNote")}</span>
        </div>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">{t("aiSettings.grp.prompt")}</div>
        <div className="pane-hint">
          {t("aiSettings.promptOrder")}
        </div>
        <div className="pref-row" style={{ display: "block" }}>
          <span className="pref-label">{t("aiSettings.customInstructions")}</span>
          <textarea
            className="input ai-custom"
            rows={3}
            maxLength={500}
            value={prefs.customInstructions}
            onChange={(e) => onChange({ customInstructions: e.target.value })}
            placeholder={t("aiSettings.customInstructionsPlaceholder")}
          />
          <span className="pref-note">
            {tf("aiSettings.customInstructionsNote2", { n: prefs.customInstructions.length })}
          </span>
        </div>
        <details className="ai-prompt-view">
          <summary>{tf("aiSettings.viewBuiltinPrompt2", { tokens: Math.round(fullPrompt.length / 1.6).toLocaleString() })}</summary>
          <pre>{fullPrompt}</pre>
        </details>
        <div className="pref-note">
          {tf("aiSettings.promptNote2", { n: FORMULA_NAMES.length })}
        </div>
        <div className="pref-note" style={{ marginTop: 6 }}>
          {t("aiSettings.sourceNote")}
        </div>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">{t("aiSettings.grp.privacy")}</div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={prefs.keepHistory} onChange={(e) => onChange({ keepHistory: e.target.checked })} />
            {t("aiSettings.keepHistory")}
          </label>
          <span className="pref-note">{t("aiSettings.keepHistoryNote")}</span>
        </div>
        <div className="pane-hint" style={{ marginTop: 6 }}>
          {t("aiSettings.dataFlow")}
        </div>
      </div>
    </div>
  );
}
