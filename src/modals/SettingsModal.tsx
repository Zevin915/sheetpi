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
                    <div className="pane-hint">勾选的按钮 / 控件会显示在界面上，选择保存在本机；隐藏按钮不影响对应快捷键。</div>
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
                    <div className="pane-hint">调整界面密度与配色，立即生效。</div>
                    <div className="pref-row">
                      <span className="pref-label">图标大小</span>
                      <div className="seg">
                        {ICON_SIZES.map((x) => (
                          <button key={x.key}
                            className={"seg-btn" + (uiPrefs.iconSize === x.key ? " on" : "")}
                            onClick={() => updateUiPrefs({ iconSize: x.key })}>{x.label}</button>
                        ))}
                      </div>
                    </div>
                    <div className="pref-row">
                      <span className="pref-label">风格</span>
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
                        自动保存（有写回权限时定时保存）
                      </label>
                      <span className="pref-note">无写回权限时只保存本地恢复点，不触发下载。</span>
                    </div>
                    <div className="pref-row">
                      <label className="pref-check">
                        <input type="checkbox" checked={uiPrefs.minimal} onChange={(e) => updateUiPrefs({ minimal: e.target.checked })} />
                        极简模式（隐藏工具栏和公式栏）
                      </label>
                      <span className="pref-note">适合只看表格/演示；顶栏按钮也可以快速切换。</span>
                    </div>
                    <div className="pref-row">
                      <label className="pref-check">
                        <input type="checkbox" checked={uiPrefs.hideNavWhenAgent} onChange={(e) => updateUiPrefs({ hideNavWhenAgent: e.target.checked })} />
                        打开右侧面板时自动隐藏方向舵
                      </label>
                      <span className="pref-note">默认开启；关闭后方向舵会停在面板左侧，不遮挡内容。</span>
                    </div>
                    <div className="pref-row">
                      <label className="pref-check">
                        <input type="checkbox" checked={uiPrefs.logEnabled} onChange={(e) => updateUiPrefs({ logEnabled: e.target.checked })} />
                        记录使用日志（启动/关闭/功能/AI/错误）
                      </label>
                      <span className="pref-note">只记录操作类型、区域与耗时，不记录单元格内容、输入原文或 API Key；本机保留 7 天。</span>
                    </div>
                    <div className="pref-row">
                      <span className="pref-label">{t("settings.logs")}</span>
                      <button className="btn" onClick={() => { void downloadLogs().then((n) => showToast(tf("settings.logExported", { n }))); }}>导出 JSON</button>
                      <button className="btn" onClick={() => { void clearAllLogs().then(() => showToast(t("settings.logCleared"))); }}>清空</button>
                      <span className="pref-note">{getRingCount()} 条（本次会话）</span>
                    </div>
                    <div className="pref-row">
                      <label className="pref-check">
                        <input type="checkbox" checked={uiPrefs.defaultOpen} disabled={!isTauri}
                          onChange={(e) => updateUiPrefs({ defaultOpen: e.target.checked })} />
                        设为 xlsx / csv 默认打开方式（桌面版）
                      </label>
                      <span className="pref-note">Web 版受浏览器限制暂不可用，桌面版（Tauri 文件关联）可用；当前可通过拖拽文件进窗口打开。</span>
                    </div>
                    <div className="pref-row">
                      <span className="pref-label">鼠标移开后菜单收起</span>
                      <div className="seg">
                        {HOVER_SPEEDS.map((x) => (
                          <button key={x.key}
                            className={"seg-btn" + (uiPrefs.hoverSpeed === x.key ? " on" : "")}
                            onClick={() => updateUiPrefs({ hoverSpeed: x.key })}>{x.label}</button>
                        ))}
                      </div>
                      <span className="pref-note">悬停即显示；鼠标移开后保留多久再收起，慢更不容易误关。</span>
                    </div>
                  </>
                )}

                {settingsTab === "shortcuts" && (
                  <>
                    <div className="pane-hint">常用操作快捷键。</div>
                    <div className="shortcut-grid">
                      <span><kbd>⌘S</kbd> 保存</span>
                      <span><kbd>⌘O</kbd> 打开</span>
                      <span><kbd>⌘C / ⌘V</kbd> 复制 / 粘贴</span>
                      <span><kbd>⌘X</kbd> 剪切</span>
                      <span><kbd>⌘Enter</kbd> 填满选区</span>
                      <span><kbd>⌘D</kbd> 向下填充</span>
                      <span><kbd>Enter</kbd>（多选时输入后）填满选区</span>
                      <span><kbd>Esc</kbd> 取消格式刷</span>
                    </div>
                  </>
                )}
              </div>
            </div>
            <div className="settings-foot">
              <button onClick={resetAllSettings}>恢复全部默认</button>
              <button className="primary" onClick={() => setShowSettings(false)}>完成</button>
            </div>
          </div>
        </div>
  );
}
