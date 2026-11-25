import { useEffect, useRef, useState } from "react";
import { getAPI } from "./univer";
import { chartOption, echarts, type ChartModel } from "./chartView";
import { IconArrowsMove } from "@tabler/icons-react";
import { getViewportScroll } from "./repaint";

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
  const boxRef = useRef<HTMLDivElement>(null);
  const inst = useRef<any>(null);
  const [moving, setMoving] = useState(false);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const startRect = useRef<{ left: number; top: number } | null>(null);
  const dragRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;

  useEffect(() => {
    if (!ref.current) return;
    const chartInst = echarts.init(ref.current, undefined, { renderer: "canvas" });
    inst.current = chartInst;
    chartInst.setOption(chartOption(chart, dark), true);
    return () => { chartInst.dispose(); inst.current = null; };
  }, [chart.id]);
  useEffect(() => { inst.current?.setOption(chartOption(chart, dark), true); }, [chart, dark]);
  useEffect(() => { inst.current?.resize(); }, [width, height]);

  const beginMove = (e: React.MouseEvent) => {
    e.stopPropagation();
    const r = boxRef.current?.getBoundingClientRect();
    if (!r) return;
    start.current = { x: e.clientX, y: e.clientY };
    startRect.current = { left: r.left, top: r.top };
    dragRef.current = { x: 0, y: 0 };
    setDrag({ x: 0, y: 0 });
    setMoving(true);
  };
  const commitMove = () => {
    if (!startRect.current) return;
    const { x, y } = dragRef.current;
    onMoveRef.current(x, y, startRect.current.left + x, startRect.current.top + y);
    start.current = null;
    startRect.current = null;
    dragRef.current = { x: 0, y: 0 };
    setDrag(null);
    setMoving(false);
  };
  useEffect(() => {
    if (!moving) return;
    const move = (e: PointerEvent) => {
      if (!start.current) return;
      const d = { x: e.clientX - start.current.x, y: e.clientY - start.current.y };
      dragRef.current = d;
      setDrag(d);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        start.current = null; startRect.current = null; dragRef.current = { x: 0, y: 0 };
        setDrag(null); setMoving(false);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("keydown", key);
    };
  }, [moving]);

  return (
    <div ref={boxRef} className={"chart-box" + (moving ? " moving" : "")}
      data-chart-id={chart.id}
      style={{ left, top, width, height, transform: drag ? `translate3d(${drag.x}px,${drag.y}px,0)` : undefined }}
      title={chart.title || "图表"} onClick={moving ? commitMove : undefined}>
      <div ref={ref} className="chart-box-inner" />
      <button className="chart-edit" title="编辑图表" onClick={(e) => { e.stopPropagation(); onEdit(chart); }}>✎</button>
      {/* 导入的图表也要能在应用内删除（之前只有应用内新建的图表有删除按钮） */}
      <button className="chart-del" title="删除图表" onClick={(e) => { e.stopPropagation(); onDelete(chart.id); }}>×</button>
      <button className={"chart-move" + (moving ? " on" : "")} title={moving ? "点击放下图表" : "移动图表"}
        onClick={(e) => { if (moving) { e.stopPropagation(); commitMove(); } else beginMove(e); }}>
        <IconArrowsMove size={13} stroke={2} />
      </button>
      {moving && <div className="chart-move-hint">移动中 · 点击图表放下 · Esc 取消</div>}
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
    let cx: number | null = null, cy: number | null = null;
    const step = () => {
      const el = layerRef.current;
      if (el) {
        try {
          const vp = getViewportScroll();
          if (vp) {
            if (cx == null || cy == null) { cx = vp.x; cy = vp.y; }
            else {
              cx += (vp.x - cx) * 0.45;
              cy += (vp.y - cy) * 0.45;
              if (Math.abs(vp.x - cx) < 0.05) cx = vp.x;
              if (Math.abs(vp.y - cy) < 0.05) cy = vp.y;
            }
            el.style.transform = `translate3d(${-cx}px,${-cy}px,0)`;
          }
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
