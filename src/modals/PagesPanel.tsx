import type { Dispatch, RefObject, SetStateAction } from "react";
import { BLANK_PAGE_HTML, createPage, type PageDoc } from "../pages";
import { useT } from "../i18n";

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
  const { t, tf } = useT();
  const { activeKey, activePageId, markPagesEdited, openPage, pagesRef, pagesVersion, savePagesNow, setActivePageId, setPagesVersion, setShowPages } = ctx;
  return (
        <div className="page-list-overlay" onClick={() => setShowPages(false)}>
          <div className="page-list-modal page-gallery-modal" onClick={(e) => e.stopPropagation()}>
            <div className="page-list-head">
              <span>我的页面</span>
              <div className="page-list-actions">
                <button className="page-btn" onClick={() => {
                  const pg = createPage(t("pages.new"), BLANK_PAGE_HTML);
                  pagesRef.current[activeKey] = [...(pagesRef.current[activeKey] ?? []), pg];
                  setPagesVersion((v) => v + 1);
                  markPagesEdited();
                  savePagesNow();
                  openPage(pg.id);
                  setShowPages(false);
                }}>新建页面</button>
                <button className="page-btn" onClick={() => setShowPages(false)}>关闭</button>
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
                            : <div className="page-card-empty">空页面</div>}
                        </div>
                        <div className="page-card-foot">
                          <span className="page-card-title" title={p.title}>{p.title}</span>
                          <span className="page-card-time">{new Date(p.updatedAt).toLocaleDateString("zh-CN")}</span>
                        </div>
                        <div className="page-card-actions">
                          <button className="page-card-btn" onClick={() => { openPage(p.id); setShowPages(false); }}>{t("pages.open")}</button>
                          <button className="page-card-btn" onClick={() => {
                            const name = window.prompt(t("pages.titlePlaceholder"), p.title);
                            if (!name || !name.trim()) return;
                            p.title = name.trim().slice(0, 60);
                            p.updatedAt = Date.now();
                            setPagesVersion((v) => v + 1);
                            markPagesEdited();
                            savePagesNow();
                          }}>改名</button>
                          <button className="page-card-btn danger" onClick={() => {
                            if (!window.confirm(tf("pages.deleteConfirm", { name: p.title }))) return;
                            pagesRef.current[activeKey] = list.filter((x) => x.id !== p.id);
                            if (activePageId === p.id) setActivePageId(null);
                            setPagesVersion((v) => v + 1);
                            markPagesEdited();
                            savePagesNow();
                          }}>删除</button>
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
                      <div className="page-card-new-inner"><span>＋</span><span>新建页面</span></div>
                    </div>
                    {!list.length && <div className="page-gallery-empty">还没有页面。新建一个，或让助手“做一个太阳系演示页”。</div>}
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
  );
}
