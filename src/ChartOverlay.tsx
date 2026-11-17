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

function layoutFor(chart: ChartModel, sheet: any, viewportW: number, viewportH: number) {
  const scroll = sheet?.getScrollState?.() ?? {};
  const startRow = Number(scroll.sheetViewStartRow ?? 0);
  const startCol = Number(scroll.sheetViewStartColumn ?? 0);
  const offX = Number(scroll.offsetX ?? 0);
  const offY = Number(scroll.offsetY ?? 0);
  const x = HEADER_W + prefixSize(sheet, "col", chart.anchor.col) - prefixSize(sheet, "col", startCol) + offX;
  const y = HEADER_H + prefixSize(sheet, "row", chart.anchor.row) - prefixSize(sheet, "row", startRow) + offY;
  let w = chart.anchor.width ?? 420;
  let h = chart.anchor.height ?? 260;
  if (chart.anchor.toCol != null) w = Math.max(120, prefixSize(sheet, "col", chart.anchor.toCol) - prefixSize(sheet, "col", chart.anchor.col));
  if (chart.anchor.toRow != null) h = Math.max(80, prefixSize(sheet, "row", chart.anchor.toRow) - prefixSize(sheet, "row", chart.anchor.row));
  const visible = x + w > 0 && y + h > 0 && x < viewportW && y < viewportH;
  return { left: x, top: y, width: Math.max(120, w), height: Math.max(80, h), visible };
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

function ChartBox({ chart, dark, left, top, width, height, onDelete, onEdit, onMove }: { chart: ChartModel; dark: boolean; left: number; top: number; width: number; height: number; onDelete: (id: string) => void; onEdit: (chart: ChartModel) => void; onMove: (dx: number, dy: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const inst = useRef<any>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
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
    setDrag({ x: 0, y: 0 });
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    setDrag({ x: e.clientX - start.current.x, y: e.clientY - start.current.y });
  };
  const up = () => {
    if (start.current && drag) onMove(drag.x, drag.y);
    start.current = null;
    setDrag(null);
  };
  return (
    <div className="chart-box" style={{ left: left + (drag?.x ?? 0), top: top + (drag?.y ?? 0), width, height }}
      title={chart.title || "图表"} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <div ref={ref} className="chart-box-inner" />
      <button className="chart-edit" title="编辑图表" onClick={() => onEdit(chart)}>✎</button>
      {chart.source === "created" && <button className="chart-del" title="删除图表" onClick={() => onDelete(chart.id)}>×</button>}
    </div>
  );
}

export function ChartOverlay({ charts, version, onDelete, onEdit, onMove }: { charts: ChartModel[]; version: number; onDelete: (id: string) => void; onEdit: (chart: ChartModel) => void; onMove: (id: string, dCol: number, dRow: number) => void }) {
  // 没有图表时不挂载轮询，避免普通文件每 300ms 取一次 sheet
  if (!charts.length) return null;
  return <ChartLayer charts={charts} version={version} onDelete={onDelete} onEdit={onEdit} onMove={onMove} />;
}

function ChartLayer({ charts, version, onDelete, onEdit, onMove }: { charts: ChartModel[]; version: number; onDelete: (id: string) => void; onEdit: (chart: ChartModel) => void; onMove: (id: string, dCol: number, dRow: number) => void }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setTick((v) => v + 1), 300);
    return () => window.clearInterval(t);
  }, []);
  let sheet: any = null;
  try {
    const wb = (getAPI() as any).getActiveWorkbook();
    sheet = wb?.getActiveSheet?.();
  } catch { /* ignore */ }
  if (!sheet) return null;
  const sid = sheet.getSheetId?.();
  const dark = document.documentElement.dataset.theme === "dark";
  const w = document.querySelector(".grid-wrap")?.clientWidth ?? 1000;
  const h = document.querySelector(".grid-wrap")?.clientHeight ?? 600;
  return (
    <div className="chart-layer" aria-label="工作表图表">
      {charts.filter((c) => c.sheetId === sid).map((c) => {
        const l = layoutFor(c, sheet, w, h);
        if (!l.visible) return null;
        return <ChartBox key={`${c.id}-${version}`} chart={c} dark={dark} left={l.left} top={l.top} width={l.width} height={l.height}
          onDelete={onDelete} onEdit={onEdit}
          onMove={(dx, dy) => {
            const target = cellAt(sheet, l.left + dx + 4, l.top + dy + 4);
            onMove(c.id, target.col - c.anchor.col, target.row - c.anchor.row);
          }} />;
      })}
    </div>
  );
}
