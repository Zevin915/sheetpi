import type { Dispatch, RefObject, SetStateAction } from "react";
import { BLANK_PAGE_HTML, createPage, type PageDoc } from "../pages";
import { useT } from "../i18n";
import { appConfirm } from "../appConfirm";
import { appPrompt } from "../appPrompt";

export type PagesPanelCtx = {
  activeKey: string;
  activePageId: string | null;
  markPagesEdited: () => void;
  openPage: (id: string | null) => void;
  pagesRef: RefObject<Record<string, PageDoc[]>>;
  pagesVersion: number;
  savePagesNow: () => void;
  setActivePageId: Dispatch<SetStateAction<string | null>>;
  setPagesVersion: Dispatch<SetStateAction<number>>;
  setShowPages: Dispatch<SetStateAction<boolean>>;
};

export function PagesPanel({ ctx }: { ctx: PagesPanelCtx }) {
  const { t, tf, lang } = useT();
  const { activeKey, activePageId, markPagesEdited, openPage, pagesRef, pagesVersion, savePagesNow, setActivePageId, setPagesVersion, setShowPages } = ctx;
  return (
        <div className="page-list-overlay" onClick={() => setShowPages(false)}>
          <div className="page-list-modal page-gallery-modal" onClick={(e) => e.stopPropagation()}>
            <div className="page-list-head">
              <span>{t("pages.heading")}</span>
              <div className="page-list-actions">
                <button className="page-btn" onClick={() => {
                  const pg = createPage(t("pages.new"), BLANK_PAGE_HTML);
                  pagesRef.current[activeKey] = [...(pagesRef.current[activeKey] ?? []), pg];
                  setPagesVersion((v) => v + 1);
                  markPagesEdited();
                  savePagesNow();
                  openPage(pg.id);
                  setShowPages(false);
                }}>{t("pages.create")}</button>
                <button className="page-btn" onClick={() => setShowPages(false)}>{t("common.close")}</button>
              </div>
            </div>
            <div className="page-list-body" key={pagesVersion}>
              {(() => {
                const list = pagesRef.current[activeKey] ?? [];
                return (
                  <div className="page-gallery">
                    {list.map((p) => (
                      <div key={p.id} className="page-card">
                        <div className="page-card-preview" onClick={() => { openPage(p.id); setShowPages(false); }}>
                          {String(p.html ?? "").trim()
                            ? <iframe className="page-card-frame" title={p.title} sandbox="allow-scripts" srcDoc={p.html} tabIndex={-1} />
                            : <div className="page-card-empty">{t("pages.emptyPage")}</div>}
                        </div>
                        <div className="page-card-foot">
                          <span className="page-card-title" title={p.title}>{p.title}</span>
                          <span className="page-card-time">{new Date(p.updatedAt).toLocaleDateString(lang)}</span>
                        </div>
                        <div className="page-card-actions">
                          <button className="page-card-btn" onClick={() => { openPage(p.id); setShowPages(false); }}>{t("pages.open")}</button>
                          <button className="page-card-btn" onClick={async () => {
                            // Windows 第二批 ③：WebView2 不支持 window.prompt，改走应用内输入弹窗
                            // appPrompt（null = 用户取消；空名不生效，与原行为一致）
                            const name = await appPrompt(tf("pages.renamePrompt", { name: p.title }), { defaultValue: p.title, placeholder: t("pages.titlePlaceholder") });
                            if (name === null) return;
                            const trimmed = name.trim();
                            if (!trimmed) return;
                            p.title = trimmed.slice(0, 60);
                            p.updatedAt = Date.now();
                            setPagesVersion((v) => v + 1);
                            markPagesEdited();
                            savePagesNow();
                          }}>{t("pages.rename")}</button>
                          <button className="page-card-btn danger" onClick={async () => {
                            if (!(await appConfirm(tf("pages.deleteConfirm", { name: p.title }), { danger: true }))) return;
                            pagesRef.current[activeKey] = list.filter((x) => x.id !== p.id);
                            if (activePageId === p.id) setActivePageId(null);
                            setPagesVersion((v) => v + 1);
                            markPagesEdited();
                            savePagesNow();
                          }}>{t("common.delete")}</button>
                        </div>
                      </div>
                    ))}
                    <div className="page-card page-card-new" onClick={() => {
                      const pg = createPage(t("pages.new"), BLANK_PAGE_HTML);
                      pagesRef.current[activeKey] = [...(pagesRef.current[activeKey] ?? []), pg];
                      setPagesVersion((v) => v + 1);
                      markPagesEdited();
                      savePagesNow();
                      openPage(pg.id);
                      setShowPages(false);
                    }}>
                      <div className="page-card-new-inner"><span>＋</span><span>{t("pages.create")}</span></div>
                    </div>
                    {!list.length && <div className="page-gallery-empty">{t("pages.emptyGallery")}</div>}
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
  );
}
