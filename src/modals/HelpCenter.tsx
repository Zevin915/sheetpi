import type { Dispatch, SetStateAction } from "react";
import { HELP_CATEGORIES, helpButton, helpVisual, type HelpEntry } from "../help";
import { HelpVisual } from "../ui/HelpVisual";
import { Icon } from "../ui/icons";
import { useT } from "../i18n";

export type HelpCenterCtx = {
  helpFiltered: HelpEntry[];
  helpQuery: string;
  helpSelected: HelpEntry;
  setHelpEntryId: Dispatch<SetStateAction<string>>;
  setHelpMode: Dispatch<SetStateAction<boolean>>;
  setHelpQuery: Dispatch<SetStateAction<string>>;
  setShowHelp: Dispatch<SetStateAction<boolean>>;
};

export function HelpCenter({ ctx }: { ctx: HelpCenterCtx }) {
  const { t } = useT();
  const { helpFiltered, helpQuery, helpSelected, setHelpEntryId, setHelpMode, setHelpQuery, setShowHelp } = ctx;
  return (
        <div className="modal-mask" onClick={() => setShowHelp(false)}>
          <div className="modal help-modal" onClick={(e) => e.stopPropagation()}>
            <div className="help-head">
              <div>
                <div className="help-title"><span className="help-title-icon"><Icon name="hand" /></span>帮助中心</div>
                <div className="help-sub">按索引浏览，或搜索功能名/关键词</div>
              </div>
              <button className="settings-close" title={t("helpCenter.close")} onClick={() => setShowHelp(false)}>×</button>
            </div>
            <div className="help-search">
              <input className="input" autoFocus value={helpQuery}
                onChange={(e) => { setHelpQuery(e.target.value); }}
                placeholder={t("helpCenter.searchPlaceholder")} />
              <span>{helpFiltered.length} 条</span>
            </div>
            <div className="help-body">
              <nav className="help-nav">
                {HELP_CATEGORIES.map((cat) => {
                  const items = helpFiltered.filter((e) => e.category === cat);
                  if (!items.length) return null;
                  return (
                    <div className="help-nav-group" key={cat}>
                      <div className="help-nav-title">{cat}</div>
                      {items.map((e) => {
                        const b = helpButton(e.id);
                        return (
                          <button key={e.id} className={"help-nav-item" + (helpSelected.id === e.id ? " on" : "")}
                            onClick={() => setHelpEntryId(e.id)}>
                            <span className="help-nav-icon">{b?.text ? <b>{b.text}</b> : b?.icon ? <Icon name={b.icon} /> : <i />}</span>
                            <span className="help-nav-label">{e.title}</span>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
                {!helpFiltered.length && <div className="help-empty">没有匹配的帮助条目</div>}
              </nav>
              <article className="help-content">
                <div className="help-content-cat">{helpSelected.category}</div>
                <h2>{helpSelected.title}</h2>
                {(() => { const b = helpButton(helpSelected.id); return b ? (
                  <div className="help-button-preview">
                    <span className="help-button-icon">{b.text ? <b className="help-button-text">{b.text}</b> : b.icon ? <Icon name={b.icon} /> : "?"}</span>
                    <span className="help-button-label">{b.label}</span>
                    <span className="help-button-tag">功能区按钮</span>
                  </div>
                ) : null; })()}
                {helpVisual(helpSelected.id) && <HelpVisual kind={helpVisual(helpSelected.id)!} />}
                <p className="help-content-summary">{helpSelected.summary}</p>
                <p>{helpSelected.detail}</p>
                {helpSelected.example && <div className="help-example"><b>示例</b><br />{helpSelected.example}</div>}
                {helpSelected.shortcut && <div className="help-meta">快捷键：{helpSelected.shortcut}</div>}
                {helpSelected.docs && <div className="help-meta">相关文档：{helpSelected.docs}</div>}
                {helpSelected.keywords?.length ? <div className="help-meta">关键词：{helpSelected.keywords.join(" / ")}</div> : null}
              </article>
            </div>
            <div className="help-actions">
              <button onClick={() => { setShowHelp(false); setHelpMode(true); }}>进入帮助模式</button>
              <button className="primary" onClick={() => setShowHelp(false)}>关闭</button>
            </div>
          </div>
        </div>
  );
}
