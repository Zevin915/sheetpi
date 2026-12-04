import { useT } from "../i18n";
import type { Dispatch, SetStateAction } from "react";
import { getAPI } from "../univer";
import { Popover } from "../ui/Popover";

export type SheetsManagerPopoverCtx = {
  closePop: () => void;
  pop: { anchor: HTMLElement };
  setSheetSel: Dispatch<SetStateAction<string[]>>;
  setSheetTick: Dispatch<SetStateAction<number>>;
  sheetMgr: () => { wb: any; all: any[]; activeId: any; hiddenOf: (s: any) => boolean; idOf: (s: any) => any; nameOf: (s: any) => any; run: (action: "hide" | "unhide" | "delete" | "rename" | "copy" | "up" | "down") => Promise<any>; };
  sheetSel: string[];
  sheetTick: number;
};

export function SheetsManagerPopover({ ctx }: { ctx: SheetsManagerPopoverCtx }) {
  const { t } = useT();
  const { closePop, pop, setSheetSel, setSheetTick, sheetMgr, sheetSel, sheetTick } = ctx;
        const mgr = sheetMgr();
        void sheetTick;
        return (
          <Popover anchor={pop.anchor} onClose={closePop} width={300} hoverClose={false}>
            <div className="popover-title">{t("sheetMgr.title")}</div>
            <div className="sheet-mgr-list">
              {mgr.all.map((s: any) => {
                const id = mgr.idOf(s);
                const hidden = mgr.hiddenOf(s);
                const active = id === mgr.activeId;
                return (
                  <div className={"sheet-mgr-row" + (active ? " active" : "")} key={id}>
                    <input type="checkbox" checked={sheetSel.includes(id)}
                      onChange={() => setSheetSel((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])} />
                    <button className="sheet-mgr-name" title={hidden ? t("sheetMgr.clickToUnhide") : t("sheetMgr.switchTo")}
                      onClick={async () => {
                        if (hidden) await (getAPI() as any).executeCommand("sheet.mutation.set-worksheet-hidden", { unitId: mgr.wb.getId(), subUnitId: id, hidden: 0 });
                        await mgr.wb.setActiveSheet(s);
                        setSheetTick((v) => v + 1);
                      }}>{mgr.nameOf(s)}</button>
                    {hidden && <span className="sheet-mgr-tag">{t("sheetMgr.tagHidden")}</span>}
                    {active && !hidden && <span className="sheet-mgr-tag active-tag">{t("sheetMgr.tagActive")}</span>}
                  </div>
                );
              })}
            </div>
            <div className="sheet-mgr-actions">
              <button onClick={() => mgr.run("hide")}>{t("sheetMgr.hideSelected")}</button>
              <button onClick={() => mgr.run("unhide")}>{t("sheetMgr.unhide")}</button>
              <button className="danger" onClick={() => mgr.run("delete")}>{t("sheetMgr.deleteSelected")}</button>
            </div>
            <div className="sheet-mgr-actions">
              <button title={t("sheetMgr.renameHint")} onClick={() => mgr.run("rename")}>{t("sheetMgr.rename")}</button>
              <button title={t("sheetMgr.copyHint")} onClick={() => mgr.run("copy")}>{t("sheetMgr.copy")}</button>
              <button title={t("sheetMgr.upHint")} onClick={() => mgr.run("up")}>{t("sheetMgr.up")}</button>
              <button title={t("sheetMgr.downHint")} onClick={() => mgr.run("down")}>{t("sheetMgr.down")}</button>
            </div>
            <div className="sheet-mgr-hint">{t("sheetMgr.hint")}</div>
          </Popover>
        );
}
