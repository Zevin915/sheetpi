import { useEffect, useRef, useState } from "react";
import { getAPI } from "./univer";
import { chartOption, echarts, type ChartModel } from "./chartView";

const HEADER_W = 50;
const HEADER_H = 24;

function prefixSize(sheet: any, kind: "row" | "col", count: number): number {
  let n = 0;
  for (let i = 0; i < count; i++) {
    try {
      n += kind === "row" ? Number(sheet.getRowHeight(i) ?? 24) : Number(sheet.getColumnWidth(i) ?? 88);
    } catch {
      n += kind === "row" ? 24 : 88;
    }
  }
  return n;
}

/** 只计算相对网格的固定位置；滚动由图层 transform 跟随，避免每 300ms 跳动 */
function baseLayout(chart: ChartModel, sheet: any) {
  let w = chart.anchor.width ?? 420;
  let h = chart.anchor.height ?? 260;
  if (chart.anchor.toCol != null) w = Math.max(120, prefixSize(sheet, "col", chart.anchor.toCol) - prefixSize(sheet, "col", chart.anchor.col));
  if (chart.anchor.toRow != null) h = Math.max(80, prefixSize(sheet, "row", chart.anchor.toRow) - prefixSize(sheet, "row", chart.anchor.row));
  return {
    left: HEADER_W + prefixSize(sheet, "col", chart.anchor.col),
    top: HEADER_H + prefixSize(sheet, "row", chart.anchor.row),
    width: Math.max(120, w),
    height: Math.max(80, h),
  };
}

function cellAt(sheet: any, x: number, y: number) {
  const scroll = sheet?.getScrollState?.() ?? {};
  const startRow = Number(scroll.sheetViewStartRow ?? 0);
  const startCol = Number(scroll.sheetViewStartColumn ?? 0);
  const offX = Number(scroll.offsetX ?? 0), offY = Number(scroll.offsetY ?? 0);
  let col = startCol, accX = HEADER_W - prefixSize(sheet, "col", startCol) + offX;
  while (col < 10000) {
    const w = Number(sheet.getColumnWidth(col) ?? 88);
    if (x < accX + w) break;
    accX += w; col++;
  }
  let row = startRow, accY = HEADER_H - prefixSize(sheet, "row", startRow) + offY;
  while (row < 100000) {
    const h = Number(sheet.getRowHeight(row) ?? 24);
    if (y < accY + h) break;
    accY += h; row++;
  }
  return { col, row };
}

function ChartBox({ chart, dark, left, top, width, height, onDelete, onEdit, onMove }: { chart: ChartModel; dark: boolean; left: number; top: number; width: number; height: number; onDelete: (id: string) => void; onEdit: (chart: ChartModel) => void; onMove: (dx: number, dy: number, screenLeft: number, screenTop: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const inst = useRef<any>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const startRect = useRef<{ left: number; top: number } | null>(null);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!ref.current) return;
    const chartInst = echarts.init(ref.current, undefined, { renderer: "canvas" });
    inst.current = chartInst;
    chartInst.setOption(chartOption(chart, dark), true);
    return () => { chartInst.dispose(); inst.current = null; };
  }, [chart.id]);
  useEffect(() => {
    inst.current?.setOption(chartOption(chart, dark), true);
  }, [chart, dark]);
  useEffect(() => {
    inst.current?.resize();
  }, [width, height]);
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    start.current = { x: e.clientX, y: e.clientY };
    const r = e.currentTarget.getBoundingClientRect();
    startRect.current = { left: r.left, top: r.top };
    setDrag({ x: 0, y: 0 });
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    setDrag({ x: e.clientX - start.current.x, y: e.clientY - start.current.y });
  };
  const up = () => {
    if (start.current && drag && startRect.current) onMove(drag.x, drag.y, startRect.current.left + drag.x, startRect.current.top + drag.y);
    start.current = null;
    startRect.current = null;
    setDrag(null);
  };
  return (
    <div className={"chart-box" + (drag ? " dragging" : "")}
      style={{ left, top, width, height, transform: drag ? `translate3d(${drag.x}px,${drag.y}px,0)` : undefined }}
      title={chart.title || "图表"} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <div ref={ref} className="chart-box-inner" />
      <button className="chart-edit" title="编辑图表" onClick={() => onEdit(chart)}>✎</button>
      {chart.source === "created" && <button className="chart-del" title="删除图表" onClick={() => onDelete(chart.id)}>×</button>}
    </div>
  );
}

export function ChartOverlay({ charts, version, onDelete, onEdit, onMove }: { charts: ChartModel[]; version: number; onDelete: (id: string) => void; onEdit: (chart: ChartModel) => void; onMove: (id: string, dCol: number, dRow: number) => void }) {
  if (!charts.length) return null;
  return <ChartLayer charts={charts} version={version} onDelete={onDelete} onEdit={onEdit} onMove={onMove} />;
}

function ChartLayer({ charts, version, onDelete, onEdit, onMove }: { charts: ChartModel[]; version: number; onDelete: (id: string) => void; onEdit: (chart: ChartModel) => void; onMove: (id: string, dCol: number, dRow: number) => void }) {
  const layerRef = useRef<HTMLDivElement>(null);
  const [, setSwitch] = useState(0);
  // 只在切换 sheet / 主题时重渲染，滚动不再触发 React 更新
  useEffect(() => {
    let lastSid = "", lastDark = "";
    const check = () => {
      try {
        const sh = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
        const sid = sh?.getSheetId?.() ?? "";
        const dark = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
        if (sid !== lastSid || dark !== lastDark) {
          lastSid = sid; lastDark = dark;
          setSwitch((v) => v + 1);
        }
      } catch { /* ignore */ }
    };
    check();
    const t = window.setInterval(check, 500);
    return () => window.clearInterval(t);
  }, []);

  let sheet: any = null;
  try { sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.(); } catch { /* ignore */ }
  if (!sheet) return null;
  const sid = sheet.getSheetId?.();
  const dark = document.documentElement.dataset.theme === "dark";

  // 滚动跟随：rAF + transform，逐行增量计算 startRow/startCol 的像素偏移
  useEffect(() => {
    let raf = 0;
    let lastRow = 0, lastCol = 0, rowPx = 0, colPx = 0, seeded = false;
    const step = () => {
      const el = layerRef.current;
      if (el) {
        try {
          const sh = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
          const sc = sh?.getScrollState?.() ?? {};
          const sr = Number(sc.sheetViewStartRow ?? 0);
          const scn = Number(sc.sheetViewStartColumn ?? 0);
          if (!seeded) { lastRow = 0; lastCol = 0; rowPx = 0; colPx = 0; seeded = true; }
          if (sr > lastRow) for (let i = lastRow; i < sr; i++) rowPx += Number(sh.getRowHeight(i) ?? 24);
          else if (sr < lastRow) for (let i = sr; i < lastRow; i++) rowPx -= Number(sh.getRowHeight(i) ?? 24);
          if (scn > lastCol) for (let i = lastCol; i < scn; i++) colPx += Number(sh.getColumnWidth(i) ?? 88);
          else if (scn < lastCol) for (let i = scn; i < lastCol; i++) colPx -= Number(sh.getColumnWidth(i) ?? 88);
          lastRow = sr; lastCol = scn;
          const tx = -colPx + Number(sc.offsetX ?? 0);
          const ty = -rowPx + Number(sc.offsetY ?? 0);
          el.style.transform = `translate3d(${tx}px,${ty}px,0)`;
        } catch { /* ignore */ }
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [sid]);

  return (
    <div className="chart-layer" aria-label="工作表图表">
      <div className="chart-scroll" ref={layerRef}>
      {charts.filter((c) => c.sheetId === sid).map((c) => {
        const l = baseLayout(c, sheet);
        return <ChartBox key={`${c.id}-${version}`} chart={c} dark={dark} left={l.left} top={l.top} width={l.width} height={l.height}
          onDelete={onDelete} onEdit={onEdit}
          onMove={(_dx, _dy, screenLeft, screenTop) => {
            const wrap = document.querySelector(".grid-wrap")?.getBoundingClientRect();
            const target = cellAt(sheet, screenLeft - (wrap?.left ?? 0) + 4, screenTop - (wrap?.top ?? 0) + 4);
            onMove(c.id, target.col - c.anchor.col, target.row - c.anchor.row);
          }} />;
      })}
      </div>
    </div>
  );
}
