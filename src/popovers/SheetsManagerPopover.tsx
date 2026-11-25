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
  const { closePop, pop, setSheetSel, setSheetTick, sheetMgr, sheetSel, sheetTick } = ctx;
        const mgr = sheetMgr();
        void sheetTick;
        return (
          <Popover anchor={pop.anchor} onClose={closePop} width={300} hoverClose={false}>
            <div className="popover-title">工作表</div>
            <div className="sheet-mgr-list">
              {mgr.all.map((s: any) => {
                const id = mgr.idOf(s);
                const hidden = mgr.hiddenOf(s);
                const active = id === mgr.activeId;
                return (
                  <div className={"sheet-mgr-row" + (active ? " active" : "")} key={id}>
                    <input type="checkbox" checked={sheetSel.includes(id)}
                      onChange={() => setSheetSel((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])} />
                    <button className="sheet-mgr-name" title={hidden ? "点击取消隐藏并切换" : "切换到该工作表"}
                      onClick={async () => {
                        if (hidden) await (getAPI() as any).executeCommand("sheet.mutation.set-worksheet-hidden", { unitId: mgr.wb.getId(), subUnitId: id, hidden: 0 });
                        await mgr.wb.setActiveSheet(s);
                        setSheetTick((v) => v + 1);
                      }}>{mgr.nameOf(s)}</button>
                    {hidden && <span className="sheet-mgr-tag">隐藏</span>}
                    {active && !hidden && <span className="sheet-mgr-tag active-tag">当前</span>}
                  </div>
                );
              })}
            </div>
            <div className="sheet-mgr-actions">
              <button onClick={() => mgr.run("hide")}>隐藏选中</button>
              <button onClick={() => mgr.run("unhide")}>取消隐藏</button>
              <button className="danger" onClick={() => mgr.run("delete")}>删除选中</button>
            </div>
            <div className="sheet-mgr-actions">
              <button title="给勾选的工作表改名" onClick={() => mgr.run("rename")}>重命名</button>
              <button title="复制勾选的工作表（含数据、样式、公式；图表/图片/页面留在原表）" onClick={() => mgr.run("copy")}>复制</button>
              <button title="让勾选的工作表往前一位" onClick={() => mgr.run("up")}>上移</button>
              <button title="让勾选的工作表往后一位" onClick={() => mgr.run("down")}>下移</button>
            </div>
            <div className="sheet-mgr-hint">隐藏/删除支持多选；重命名、复制、上移、下移只针对勾选的单个表，至少保留一个可见工作表。在底部的工作表标签上右键，还有改颜色、保护等更多操作。</div>
          </Popover>
        );
}
