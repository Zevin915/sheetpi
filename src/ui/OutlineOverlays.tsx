import { useEffect, useState } from "react";
import { getAPI } from "../univer";

/** 行分组的 Excel 式 ± 覆盖层（Univer 无开源大纲 UI，自行叠加） */
export function RowOutlineOverlay({ groups, onToggle }: {
  groups: { id: string; kind: "row" | "col"; start: number; count: number; label: string; collapsed: boolean }[];
  onToggle: (id: string) => void;
}) {
  const [items, setItems] = useState<{ id: string; y: number; h: number; collapsed: boolean; label: string }[]>([]);
  useEffect(() => {
    let timer: number | undefined;
    const tick = () => {
      try {
        const api = getAPI() as any;
        const sheet = api.getActiveWorkbook()?.getActiveSheet?.();
        if (!sheet || !groups.length) { setItems([]); }
        else {
          const scroll = sheet.getScrollState?.() ?? { sheetViewStartRow: 0, offsetY: 0 };
          const from = scroll.sheetViewStartRow ?? 0;
          const heights = (a: number, b: number) => {
            let sum = 0;
            for (let r = a; r < b; r++) sum += Number(sheet.getRowHeight(r) ?? 24) || 0;
            return sum;
          };
          const scrollTop = heights(0, from) + (scroll.offsetY ?? 0);
          const headerH = 24;
          const out: any[] = [];
          for (const g of groups) {
            if (g.kind !== "row") continue;
            const y = headerH + heights(0, g.start) - scrollTop;
            const h = g.collapsed ? 0 : heights(g.start, g.start + g.count);
            if (y < headerH - 6) continue;
            out.push({ id: g.id, y, h, collapsed: g.collapsed, label: g.label });
          }
          setItems(out);
        }
      } catch { /* ignore */ }
      timer = window.setTimeout(tick, 300);
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [groups]);
  if (!items.length) return null;
  return (
    <div className="row-outline">
      {items.map((it) => (
        <div key={it.id} className="outline-group" style={{ top: it.y, height: Math.max(it.h, 0) }}>
          <button
            className={"outline-btn" + (it.collapsed ? " collapsed" : "")}
            title={it.label}
            onClick={(e) => { e.stopPropagation(); onToggle(it.id); }}
          >{it.collapsed ? "+" : "−"}</button>
          {!it.collapsed && <span className="outline-line" />}
        </div>
      ))}
    </div>
  );
}

/** 列分组的 Excel 式 ± 覆盖层（横向连线） */
export function ColOutlineOverlay({ groups, onToggle }: {
  groups: { id: string; kind: "row" | "col"; start: number; count: number; label: string; collapsed: boolean }[];
  onToggle: (id: string) => void;
}) {
  const [items, setItems] = useState<{ id: string; x: number; w: number; collapsed: boolean; label: string }[]>([]);
  useEffect(() => {
    let timer: number | undefined;
    const tick = () => {
      try {
        const api = getAPI() as any;
        const sheet = api.getActiveWorkbook()?.getActiveSheet?.();
        if (!sheet || !groups.length) { setItems([]); }
        else {
          const scroll = sheet.getScrollState?.() ?? { sheetViewStartColumn: 0, offsetX: 0 };
          const from = scroll.sheetViewStartColumn ?? 0;
          const widths = (a: number, b: number) => {
            let sum = 0;
            for (let c = a; c < b; c++) sum += Number(sheet.getColumnWidth(c) ?? 88) || 0;
            return sum;
          };
          const scrollLeft = widths(0, from) + (scroll.offsetX ?? 0);
          const headerW = 46;
          const out: any[] = [];
          for (const g of groups) {
            if (g.kind !== "col") continue;
            const x = headerW + widths(0, g.start) - scrollLeft;
            const w = g.collapsed ? 0 : widths(g.start, g.start + g.count);
            if (x < headerW - 6) continue;
            out.push({ id: g.id, x, w, collapsed: g.collapsed, label: g.label });
          }
          setItems(out);
        }
      } catch { /* ignore */ }
      timer = window.setTimeout(tick, 300);
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [groups]);
  if (!items.length) return null;
  return (
    <div className="col-outline">
      {items.map((it) => (
        <div key={it.id} className="col-outline-group" style={{ left: it.x, width: Math.max(it.w, 0) }}>
          <button
            className={"outline-btn col-outline-btn" + (it.collapsed ? " collapsed" : "")}
            title={it.label}
            onClick={(e) => { e.stopPropagation(); onToggle(it.id); }}
          >{it.collapsed ? "+" : "−"}</button>
          {!it.collapsed && <span className="col-outline-line" />}
        </div>
      ))}
    </div>
  );
}
