import { useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { AiSettings } from "../AiSettings";
import { isTauri } from "../files";
import { clearAllLogs, downloadLogs, getRingCount } from "../logger";
import { FEATURE_GROUPS, type FeatureDef } from "../appHelpers";
import { featureBlocksOf } from "../featureToggles";
import { type AiPrefs } from "../aiPrefs";
import { HOVER_SPEEDS, ICON_SIZES, THEMES, type UiPrefs } from "../uiPrefs";
import { useT, LANGS, setLangPref, getLangPref } from "../i18n";

export type SettingsModalCtx = {
  agentKey: string;
  aiPrefs: AiPrefs;
  autoSave: boolean;
  forgetAgentKey: () => void;
  has: (k: string) => boolean;
  resetAllSettings: () => void;
  setAgentKey: Dispatch<SetStateAction<string>>;
  setSettingsTab: Dispatch<SetStateAction<"features" | "appearance" | "general" | "ai" | "shortcuts">>;
  setShowSettings: Dispatch<SetStateAction<boolean>>;
  settingsTab: "features" | "appearance" | "general" | "ai" | "shortcuts";
  showToast: (msg: string) => void;
  toggleFeature: (k: string) => void;
  uiPrefs: UiPrefs;
  updateAiPrefs: (patch: Partial<AiPrefs>) => void;
  updateAutoSave: (next: boolean) => void;
  updateUiPrefs: (patch: Partial<UiPrefs>) => void;
};

function FeatureCheckbox({ f, has, toggle }: { f: FeatureDef; has: (k: string) => boolean; toggle: (k: string) => void }) {
  return (
    <label className={"settings-item" + (f.subOf ? " sub" : "")}>
      <input type="checkbox" checked={has(f.key)} onChange={() => toggle(f.key)} />
      <span>{f.label}</span>
    </label>
  );
}

export function SettingsModal({ ctx }: { ctx: SettingsModalCtx }) {
  const { agentKey, aiPrefs, autoSave, forgetAgentKey, has, resetAllSettings, setAgentKey, setSettingsTab, setShowSettings, settingsTab, showToast, toggleFeature, uiPrefs, updateAiPrefs, updateAutoSave, updateUiPrefs } = ctx;
  const { t, tf } = useT();
  const langPref = getLangPref();   // useT() 已经订阅了语言变化，切换后这里会重新渲染
  const [appVersion, setAppVersion] = useState<string | null>(null);
  useEffect(() => {
    // getVersion() 只在 Tauri 环境可用：纯浏览器不请求，版本行保持隐藏；失败也静默降级
    if (!isTauri) return;
    let alive = true;
    void import("@tauri-apps/api/app")
      .then((app) => app.getVersion())
      .then((v) => { if (alive) setAppVersion(v); })
      .catch(() => { /* 拿不到版本就不显示该行 */ });
    return () => { alive = false; };
  }, []);
  return (
        <div className="modal-mask" onClick={() => setShowSettings(false)}>
          <div className="modal settings-modal" onClick={(e) => e.stopPropagation()}>
            <div className="settings-head">
              <span>{t("settings.title")}</span>
              <button className="settings-close" title={t("settings.close")} onClick={() => setShowSettings(false)}>×</button>
            </div>
            <div className="settings-body">
              <nav className="settings-nav">
                {([
                  ["features", t("settings.tab.features")],
                  ["appearance", t("settings.tab.appearance")],
                  ["general", t("settings.tab.general")],
                  ["ai", t("settings.tab.ai")],
                  ["shortcuts", t("settings.tab.shortcuts")],
                ] as const).map(([k, label]) => (
                  <button key={k} className={"settings-tab" + (settingsTab === k ? " on" : "")}
                    onClick={() => setSettingsTab(k)}>{label}</button>
                ))}
              </nav>
              <div className="settings-pane">
                {settingsTab === "features" && (
                  <>
                    {/* 开关有五十多个：分组标题 + 两列网格 + 可滚动面板（.settings-pane 已有 overflow），不再加折叠以保持实现简单。
                        带细分开关的（格式栏总开关、智能助手按钮）单独成一族占满一行：总开关在上，细分开关缩进排在正下方，左边一条竖线连着 */}
                    <div className="pane-hint">{t("settings.featuresHint")}</div>
                    {/* 工具栏放不下时：折叠（尾部进「更多」）/ 滚动（横向滚动，无滚动条）——2026-12-23 主人设计 */}
                    <div className="pref-row">
                      <span className="pref-label">{t("settings.toolbarOverflow")}</span>
                      <div className="seg">
                        <button className={"seg-btn" + (uiPrefs.toolbarOverflow === "collapse" ? " on" : "")}
                          onClick={() => updateUiPrefs({ toolbarOverflow: "collapse" })}>{t("settings.toolbarOverflowCollapse")}</button>
                        <button className={"seg-btn" + (uiPrefs.toolbarOverflow === "scroll" ? " on" : "")}
                          onClick={() => updateUiPrefs({ toolbarOverflow: "scroll" })}>{t("settings.toolbarOverflowScroll")}</button>
                      </div>
                    </div>
                    {FEATURE_GROUPS.map((g) => (
                      <div className="settings-group" key={g.title}>
                        <div className="settings-group-title">{g.title}</div>
                        {g.note && <div className="settings-group-note">{g.note}</div>}
                        <div className="settings-grid">
                          {featureBlocksOf(g.items).map((b) => b.subs.length ? (
                            <div key={b.item.key} className="settings-family">
                              <FeatureCheckbox f={b.item} has={has} toggle={toggleFeature} />
                              <div className="settings-family-subs">
                                {b.subs.map((f) => <FeatureCheckbox key={f.key} f={f} has={has} toggle={toggleFeature} />)}
                              </div>
                            </div>
                          ) : (
                            <FeatureCheckbox key={b.item.key} f={b.item} has={has} toggle={toggleFeature} />
                          ))}
                        </div>
                      </div>
                    ))}
                  </>
                )}

                {settingsTab === "appearance" && (
                  <>
                    <div className="pane-hint">{t("settings.appearanceHint")}</div>
                    <div className="pref-row">
                      <span className="pref-label">{t("settings.iconSize")}</span>
                      <div className="seg">
                        {ICON_SIZES.map((x) => (
                          <button key={x.key}
                            className={"seg-btn" + (uiPrefs.iconSize === x.key ? " on" : "")}
                            onClick={() => updateUiPrefs({ iconSize: x.key })}>{x.label}</button>
                        ))}
                      </div>
                    </div>
                    <div className="pref-row">
                      <span className="pref-label">{t("settings.theme")}</span>
                      <div className="seg">
                        {THEMES.map((t) => (
                          <button key={t.key}
                            className={"seg-btn theme-opt" + (uiPrefs.theme === t.key ? " on" : "")}
                            onClick={() => updateUiPrefs({ theme: t.key })}>
                            <span className="theme-swatch" style={{ background: t.color }} />{t.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}

                {settingsTab === "ai" && (
                  <AiSettings
                    prefs={aiPrefs}
                    onChange={updateAiPrefs}
                    apiKey={agentKey}
                    onApiKey={setAgentKey}
                    hasKey={!!agentKey}
                    onForgetKey={forgetAgentKey}
                  />
                )}

                {settingsTab === "general" && (
                  <>
                    {/* 语言：放在最前面，切换立即生效（整个界面 + 引擎自带菜单 + AI 输出都跟着变） */}
                    <div className="pref-row">
                      <span className="pref-label">{t("settings.langLabel")}</span>
                      <div className="seg">
                        {LANGS.map((l) => (
                          <button key={l.key}
                            className={"seg-btn" + (langPref === l.key ? " on" : "")}
                            onClick={() => setLangPref(l.key)}>{l.native}</button>
                        ))}
                        <button className={"seg-btn" + (langPref === "system" ? " on" : "")}
                          onClick={() => setLangPref("system")}>{t("settings.langSystem")}</button>
                      </div>
                      <span className="pref-note">{t("settings.langHint")}</span>
                    </div>
                    <div className="pane-hint">{t("settings.generalHint")}</div>
                    <div className="pref-row">
                      <label className="pref-check">
                        <input type="checkbox" checked={autoSave} onChange={(e) => updateAutoSave(e.target.checked)} />
                        {t("settings.autoSave")}
                      </label>
                      <span className="pref-note">{t("settings.autoSaveNote")}</span>
                    </div>
                    <div className="pref-row">
                      <label className="pref-check">
                        <input type="checkbox" checked={uiPrefs.minimal} onChange={(e) => updateUiPrefs({ minimal: e.target.checked })} />
                        {t("settings.focusMode")}
                      </label>
                      <span className="pref-note">{t("settings.focusModeNote")}</span>
                    </div>
                    <div className="pref-row">
                      <label className="pref-check">
                        <input type="checkbox" checked={uiPrefs.hideNavWhenAgent} onChange={(e) => updateUiPrefs({ hideNavWhenAgent: e.target.checked })} />
                        {t("settings.hideNavWhenAgent")}
                      </label>
                      <span className="pref-note">{t("settings.hideNavWhenAgentNote")}</span>
                    </div>
                    <div className="pref-row">
                      <label className="pref-check">
                        <input type="checkbox" checked={uiPrefs.logEnabled} onChange={(e) => updateUiPrefs({ logEnabled: e.target.checked })} />
                        {t("settings.logEnabled")}
                      </label>
                      <span className="pref-note">{t("settings.logEnabledNote")}</span>
                    </div>
                    <div className="pref-row">
                      <span className="pref-label">{t("settings.logs")}</span>
                      <button className="btn" onClick={() => { void downloadLogs().then((n) => showToast(tf("settings.logExported", { n }))); }}>{t("settings.exportJson")}</button>
                      <button className="btn" onClick={() => { void clearAllLogs().then(() => showToast(t("settings.logCleared"))); }}>{t("settings.clear")}</button>
                      <span className="pref-note">{tf("settings.logCount", { n: getRingCount() })}</span>
                    </div>
                    <div className="pref-row">
                      <label className="pref-check">
                        <input type="checkbox" checked={uiPrefs.defaultOpen} disabled={!isTauri}
                          onChange={(e) => updateUiPrefs({ defaultOpen: e.target.checked })} />
                        {t("settings.defaultOpen")}
                      </label>
                      <span className="pref-note">{t("settings.defaultOpenNote")}</span>
                    </div>
                    <div className="pref-row">
                      <span className="pref-label">{t("settings.hoverSpeed")}</span>
                      <div className="seg">
                        {HOVER_SPEEDS.map((x) => (
                          <button key={x.key}
                            className={"seg-btn" + (uiPrefs.hoverSpeed === x.key ? " on" : "")}
                            onClick={() => updateUiPrefs({ hoverSpeed: x.key })}>{x.label}</button>
                        ))}
                      </div>
                      <span className="pref-note">{t("settings.hoverSpeedNote")}</span>
                    </div>
                    {/* 版本号动态取自 Tauri（bump 后自动跟随）；浏览器环境拿不到就不显示这一行 */}
                    {appVersion !== null && (
                      <div className="pref-row">
                        <span className="pref-label">{tf("settings.version", { v: appVersion })}</span>
                      </div>
                    )}
                  </>
                )}

                {settingsTab === "shortcuts" && (
                  <>
                    <div className="pane-hint">{t("settings.shortcutsHint")}</div>
                    <div className="shortcut-grid">
                      <span><kbd>⌘S</kbd> {t("settings.shortcut.save")}</span>
                      <span><kbd>⌘O</kbd> {t("settings.shortcut.open")}</span>
                      <span><kbd>⌘C / ⌘V</kbd> {t("settings.shortcut.copyPaste")}</span>
                      <span><kbd>⌘X</kbd> {t("settings.shortcut.cut")}</span>
                      <span><kbd>⌘Enter</kbd> {t("settings.shortcut.fillSelection")}</span>
                      <span><kbd>⌘D</kbd> {t("settings.shortcut.fillDown")}</span>
                      <span><kbd>Enter</kbd>{t("settings.shortcut.fillAfterType")}</span>
                      <span><kbd>Esc</kbd> {t("settings.shortcut.cancelPainter")}</span>
                    </div>
                  </>
                )}
              </div>
            </div>
            <div className="settings-foot">
              <button onClick={resetAllSettings}>{t("settings.reset")}</button>
              <button className="primary" onClick={() => setShowSettings(false)}>{t("settings.done")}</button>
            </div>
          </div>
        </div>
  );
}
