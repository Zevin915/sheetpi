import { useEffect, useRef, useState } from "react";
import { getAPI } from "./univer";
import { useT } from "./i18n";
import { chartOption, echarts, type ChartModel } from "./chartView";
import { IconArrowsMove } from "@tabler/icons-react";
import { getSheetZoom, getViewportScroll } from "./repaint";
import { chartRect, HEADER_H, HEADER_W, indexAt, resizeRect, snapRect, type ResizeHandle, type SheetRect } from "./chartLayout";

/** 引擎 API：没初始化好就返回 null，不在渲染期抛错（以前在这里直接取引擎曾把白屏引进来）。
 *  正式包没有 window.__SHEETPI__ 调试钩子，跟随滚动 / 缩放必须显式把这个传给 repaint 的读取函数 */
function safeAPI(): any {
  try { return getAPI() as any; } catch { return null; }
}

/** 拖动放下后图表的新位置：在哪一格、格内偏移多少像素；size 是它现在的大小（导入的“从哪格到哪格”的图挪动后改按大小记） */
export type ChartDrop = { col: number; row: number; offX?: number; offY?: number; size?: { width: number; height: number } };

/** 自动对齐的吸附距离（像素）：离别的图表的边 / 中线、或离网格线这么近就吸上去 */
const SNAP_PX = 8;

type Guides = { x: number | null; y: number | null; left: number; top: number; right: number; bottom: number } | null;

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

/** 这张表的行高 / 列宽（传给 chartLayout 的纯逻辑用） */
function sizeOfSheet(sheet: any) {
  return (kind: "row" | "col", i: number) => {
    try {
      return Number(kind === "row" ? sheet.getRowHeight(i) ?? 24 : sheet.getColumnWidth(i) ?? 88);
    } catch {
      return kind === "row" ? 24 : 88;
    }
  };
}

/** 只计算相对网格的固定位置；滚动由图层 transform 跟随，避免每 300ms 跳动。
 *  大小的算法和摆放避让共用 chartLayout.chartRect（以前两边各算一套，导入的图会被新图压住） */
function baseLayout(chart: ChartModel, sheet: any) {
  return chartRect(chart.anchor, sizeOfSheet(sheet));
}

/** 表上某个像素位置落在哪一格、离这一格的左上角多远（像素，相对网格左上角，含行头列头） */
function cellAtPx(sheet: any, x: number, y: number) {
  const maxCols = Math.max(1, Number(sheet.getMaxColumns?.() ?? 16384));
  const maxRows = Math.max(1, Number(sheet.getMaxRows?.() ?? 1048576));
  let col = 0, accX = HEADER_W;
  while (col < maxCols) {
    const w = Number(sheet.getColumnWidth(col) ?? 88);
    if (x < accX + w) break;
    accX += w; col++;
  }
  let row = 0, accY = HEADER_H;
  while (row < maxRows) {
    const h = Number(sheet.getRowHeight(row) ?? 24);
    if (y < accY + h) break;
    accY += h; row++;
  }
  return { col, row, offX: Math.max(0, Math.round(x - accX)), offY: Math.max(0, Math.round(y - accY)) };
}

/** 某个像素位置附近（吸附距离内）的列 / 行分界线 */
function gridLinesNear(sheet: any, x: number, y: number) {
  const sizeOf = sizeOfSheet(sheet);
  const near = (kind: "row" | "col", value: number) => {
    const head = kind === "row" ? HEADER_H : HEADER_W;
    const out: number[] = [];
    const from = Math.max(0, indexAt(kind, value - SNAP_PX - 1, sizeOf) - 1);
    let acc = head + prefixSize(sheet, kind, from);
    for (let i = from; i < from + 4 && acc <= value + SNAP_PX; i++) {
      if (acc >= value - SNAP_PX) out.push(acc);
      acc += sizeOf(kind, i);
    }
    return out;
  };
  return { xs: near("col", x), ys: near("row", y) };
}

/** 缩放手柄的方位（四条边 + 四个角），和 chartLayout.resizeRect 对应 */
const RESIZE_HANDLES: ResizeHandle[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

function ChartBox({ chart, dark, left, top, width, height, hovered, zoom, peers, gridLines, onDelete, onEdit, onGuides, onDrop, onResizeEnd }: {
  chart: ChartModel; dark: boolean; left: number; top: number; width: number; height: number;
  /** 指针悬在这张图上（图层命中测试给出）：露出缩放手柄和工具按钮 */
  hovered: boolean;
  /** 工作表的缩放比例：图层整体放大了这么多倍，鼠标在屏幕上移动的距离要除以它才是表上的像素 */
  zoom: number;
  /** 同一张表上别的图表在表上的矩形（吸附用） */
  peers: SheetRect[];
  /** 正在拖的位置附近有哪些网格线（吸附用） */
  gridLines: (x: number, y: number) => { xs: number[]; ys: number[] };
  onDelete: (id: string) => void; onEdit: (chart: ChartModel) => void;
  /** 参考线：拖动中每次吸附结果变化时回调；拖结束回调 null */
  onGuides: (g: Guides) => void;
  /** 放下：相对原位置的位移（像素，表上坐标） */
  onDrop: (d: { x: number; y: number }) => void;
  /** 缩放结束：拖出来的新矩形（表上像素）；Esc 取消时不回调 */
  onResizeEnd: (rect: SheetRect) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const inst = useRef<any>(null);
  // 图里的默认文字（系列名、单位后缀）跟语言走：切换语言时重算 option
  const { t, lang } = useT();
  const [moving, setMoving] = useState(false);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [snapped, setSnapped] = useState(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  // 缩放：拖动中的实时矩形只存在本地（onResizeEnd 提交后才写回模型），避免中途重建 ECharts 实例
  const [resizing, setResizing] = useState<{ handle: ResizeHandle; x: number; y: number } | null>(null);
  const [live, setLive] = useState<SheetRect | null>(null);
  const resizeBase = useRef<SheetRect>({ left: 0, top: 0, width: 0, height: 0 });
  const liveRef = useRef<SheetRect | null>(null);
  const liveRaf = useRef(0);
  const onGuidesRef = useRef(onGuides);
  onGuidesRef.current = onGuides;
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;
  const onResizeEndRef = useRef(onResizeEnd);
  onResizeEndRef.current = onResizeEnd;
  const peersRef = useRef(peers);
  peersRef.current = peers;
  const gridLinesRef = useRef(gridLines);
  gridLinesRef.current = gridLines;

  useEffect(() => {
    if (!ref.current) return;
    const chartInst = echarts.init(ref.current, undefined, { renderer: "canvas" });
    inst.current = chartInst;
    chartInst.setOption(chartOption(chart, dark), true);
    return () => { chartInst.dispose(); inst.current = null; };
  }, [chart.id]);
  useEffect(() => { inst.current?.setOption(chartOption(chart, dark), true); }, [chart, dark, lang]);
  // 拖手柄时宽高每帧都在变：ECharts 按 canvas 重排重绘，内容实时跟随、不留黑边
  const effW = live ? live.width : width;
  const effH = live ? live.height : height;
  useEffect(() => { inst.current?.resize(); }, [effW, effH]);

  const beginMove = (e: React.MouseEvent) => {
    e.stopPropagation();
    start.current = { x: e.clientX, y: e.clientY };
    dragRef.current = { x: 0, y: 0 };
    setDrag({ x: 0, y: 0 });
    setMoving(true);
  };
  const endMove = () => {
    start.current = null;
    setDrag(null);
    setMoving(false);
    setSnapped(false);
    onGuidesRef.current(null);
  };
  const commitMove = () => {
    if (!start.current) return;
    onDropRef.current(dragRef.current);
    endMove();
  };
  useEffect(() => {
    if (!moving) return;
    const move = (e: PointerEvent) => {
      if (!start.current) return;
      const raw = { x: (e.clientX - start.current.x) / (zoom || 1), y: (e.clientY - start.current.y) / (zoom || 1) };
      // 自动对齐：吸到别的图表的边 / 中线，或者附近的网格线
      const rect = { left: left + raw.x, top: top + raw.y, width, height };
      const s = snapRect(rect, peersRef.current, SNAP_PX, gridLinesRef.current(rect.left, rect.top));
      const d = { x: s.left - left, y: s.top - top };
      dragRef.current = d;
      setDrag(d);
      setSnapped(s.guideX != null || s.guideY != null);
      if (s.guideX == null && s.guideY == null) { onGuidesRef.current(null); return; }
      // 参考线画在“正在拖的图 + 别的图”的整体范围里
      const all = [rect, ...peersRef.current];
      const leftMost = Math.min(...all.map((r) => r.left)), topMost = Math.min(...all.map((r) => r.top));
      const rightMost = Math.max(...all.map((r) => r.left + r.width)), bottomMost = Math.max(...all.map((r) => r.top + r.height));
      onGuidesRef.current({ x: s.guideX, y: s.guideY, left: leftMost, top: topMost, right: rightMost, bottom: bottomMost });
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") endMove(); };
    window.addEventListener("pointermove", move);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("keydown", key);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moving, left, top, width, height, zoom]);

  const stopLivePaint = () => {
    if (liveRaf.current) { cancelAnimationFrame(liveRaf.current); liveRaf.current = 0; }
    liveRef.current = null;
  };
  const beginResize = (e: React.PointerEvent, handle: ResizeHandle) => {
    e.stopPropagation();
    e.preventDefault();
    resizeBase.current = { left, top, width, height };
    liveRef.current = { left, top, width, height };
    setLive({ left, top, width, height });
    setResizing({ handle, x: e.clientX, y: e.clientY });
  };
  useEffect(() => {
    if (!resizing) return;
    // 指针移动比屏幕刷新快：同一帧的多次 move 合并成一次重绘（ECharts resize 是整幅重画）
    const apply = (r: SheetRect) => {
      liveRef.current = r;
      if (!liveRaf.current) {
        liveRaf.current = requestAnimationFrame(() => {
          liveRaf.current = 0;
          if (liveRef.current) setLive(liveRef.current);
        });
      }
    };
    const move = (e: PointerEvent) => {
      const d = resizing;
      apply(resizeRect(resizeBase.current, d.handle, (e.clientX - d.x) / (zoom || 1), (e.clientY - d.y) / (zoom || 1)));
    };
    const finish = () => {
      const r = liveRef.current;
      stopLivePaint();
      setResizing(null);
      setLive(null);
      // 指针没挪动（点了手柄就松开）不算缩放；位置和尺寸都对不上才提交
      const b = resizeBase.current;
      if (r && (Math.round(r.width) !== Math.round(b.width) || Math.round(r.height) !== Math.round(b.height)
        || Math.round(r.left) !== Math.round(b.left) || Math.round(r.top) !== Math.round(b.top))) {
        onResizeEndRef.current(r);
      }
    };
    const cancel = () => {
      stopLivePaint();
      setResizing(null);
      setLive(null);
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") cancel(); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resizing, zoom]);

  return (
    <div ref={boxRef} className={"chart-box" + (moving ? " moving" : "") + (moving && snapped ? " snapped" : "") + (resizing ? " resizing" : "") + (hovered && !moving ? " hovered" : "")}
      data-chart-id={chart.id}
      style={{ left: live ? live.left : left, top: live ? live.top : top, width: effW, height: effH, transform: drag ? `translate3d(${drag.x}px,${drag.y}px,0)` : undefined }}
      title={chart.title || t("chart.defaultTitle")} onClick={moving ? commitMove : undefined}>
      <div ref={ref} className="chart-box-inner" />
      {/* 缩放手柄：四边 + 四角的热区（指针靠近边缘就变方向光标），悬停 / 拖动中露出手柄方块。
          热区放在按钮前面：重叠处（右上角挨着删除按钮）让按钮优先响应 */}
      {RESIZE_HANDLES.map((h) => (
        <div key={h} className={`chart-rz chart-rz-${h}`} onPointerDown={(e) => beginResize(e, h)} />
      ))}
      {RESIZE_HANDLES.map((h) => <div key={h} className={`chart-rz-dot ${h}`} />)}
      <button className="chart-edit" title={t("chart.editChart")} onClick={(e) => { e.stopPropagation(); onEdit(chart); }}>✎</button>
      {/* 导入的图表也要能在应用内删除（之前只有应用内新建的图表有删除按钮） */}
      <button className="chart-del" title={t("chart.deleteChart")} onClick={(e) => { e.stopPropagation(); onDelete(chart.id); }}>×</button>
      <button className={"chart-move" + (moving ? " on" : "")} title={moving ? t("chart.clickToDrop") : t("chart.moveChart")}
        onClick={(e) => { if (moving) { e.stopPropagation(); commitMove(); } else beginMove(e); }}>
        <IconArrowsMove size={13} stroke={2} />
      </button>
      {moving && <div className="chart-move-hint" style={{ transform: `scale(${1 / (zoom || 1)})`, transformOrigin: "left bottom" }}>{t("chart.moveHint")}</div>}
    </div>
  );
}

export function ChartOverlay({ charts, version, onDelete, onEdit, onMove, onResize }: {
  charts: ChartModel[]; version: number;
  onDelete: (id: string) => void; onEdit: (chart: ChartModel) => void;
  /** 图表被拖到新位置：at 里有格子、格内偏移和当前大小 */
  onMove: (id: string, at: ChartDrop) => void;
  /** 图表被拖手柄缩放：at 里有新位置（拖左 / 上边时起点格会变）、格内偏移和新大小 */
  onResize: (id: string, at: ChartDrop) => void;
}) {
  if (!charts.length) return null;
  return <ChartLayer charts={charts} version={version} onDelete={onDelete} onEdit={onEdit} onMove={onMove} onResize={onResize} />;
}

function ChartLayer({ charts, version, onDelete, onEdit, onMove, onResize }: { charts: ChartModel[]; version: number; onDelete: (id: string) => void; onEdit: (chart: ChartModel) => void; onMove: (id: string, at: ChartDrop) => void; onResize: (id: string, at: ChartDrop) => void }) {
  const layerRef = useRef<HTMLDivElement>(null);
  const { t } = useT();
  const [, setSwitch] = useState(0);
  // 自动对齐的参考线（拖动中才有）
  const [guides, setGuides] = useState<Guides>(null);
  // 工作表的缩放比例：图层整体按它缩放（以前不跟随缩放，缩放后图的位置和大小就对不上格子）
  const [zoom, setZoom] = useState(() => getSheetZoom(safeAPI()));
  const zoomRef = useRef(zoom);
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

  // 切换 / 关闭文档的瞬间可能拿不到活动工作表：这里不能提前 return，否则下面的 useEffect 少调用一次，
  // Hook 数量变化会让 React 卸载整个应用（未保存内容随之丢失）。把“无工作表”的返回放到所有 Hook 之后。
  let sheet: any = null;
  try { sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.(); } catch { /* ignore */ }
  const sid = sheet?.getSheetId?.() ?? "";
  const dark = document.documentElement.dataset.theme === "dark";

  // 滚动跟随：rAF + transform，逐行增量计算 startRow/startCol 的像素偏移
  useEffect(() => {
    let raf = 0;
    let cx: number | null = null, cy: number | null = null;
    const step = () => {
      const el = layerRef.current;
      if (el) {
        try {
          const a = safeAPI();
          const z = getSheetZoom(a);
          if (z !== zoomRef.current) { zoomRef.current = z; setZoom(z); }
          const vp = getViewportScroll(a);
          if (vp) {
            if (cx == null || cy == null) { cx = vp.x; cy = vp.y; }
            else {
              cx += (vp.x - cx) * 0.45;
              cy += (vp.y - cy) * 0.45;
              if (Math.abs(vp.x - cx) < 0.05) cx = vp.x;
              if (Math.abs(vp.y - cy) < 0.05) cy = vp.y;
            }
            // 滚动值按 100% 的像素记：先按比例缩放整个图层，再减去（同样按比例缩过的）滚动
            el.style.transform = `translate3d(${-cx * z}px,${-cy * z}px,0) scale(${z})`;
          }
        } catch { /* ignore */ }
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [sid]);

  // 悬停命中：图表本体对指针穿透（不挡滚轮和下面的选格），所以用图层统一侦测——
  // 屏幕坐标按 transform（滚动 + 缩放）换回表上坐标，落在哪张图的矩形里就亮出它的手柄和按钮
  const mineRef = useRef<{ c: ChartModel; r: SheetRect }[]>([]);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const hoverRef = useRef<string | null>(null);
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const el = layerRef.current;
      if (!el) return;
      let id: string | null = null;
      try {
        const rc = el.getBoundingClientRect();
        const z = zoomRef.current || 1;
        const x = (e.clientX - rc.left) / z, y = (e.clientY - rc.top) / z;
        for (const m of mineRef.current) {
          if (x >= m.r.left && x <= m.r.left + m.r.width && y >= m.r.top && y <= m.r.top + m.r.height) { id = m.c.id; break; }
        }
      } catch { /* ignore */ }
      if (id !== hoverRef.current) { hoverRef.current = id; setHoverId(id); }
    };
    window.addEventListener("pointermove", onMove);
    return () => window.removeEventListener("pointermove", onMove);
  }, []);

  // 所有 Hook 都已调用完，这里再按“没有活动工作表”返回空
  if (!sheet) return null;
  const mine = charts.filter((c) => c.sheetId === sid).map((c) => ({ c, r: baseLayout(c, sheet) }));
  mineRef.current = mine;
  return (
    <div className="chart-layer" aria-label={t("chart.sheetCharts")} style={{ clipPath: `inset(${HEADER_H * zoom}px 48px 60px ${HEADER_W * zoom}px)` }}>
      <div className="chart-scroll" ref={layerRef}>
      {mine.map(({ c, r }) => (
        <ChartBox key={`${c.id}-${version}`} chart={c} dark={dark} left={r.left} top={r.top} width={r.width} height={r.height} hovered={hoverId === c.id} zoom={zoom}
          peers={mine.filter((o) => o.c !== c).map((o) => o.r)}
          gridLines={(x, y) => gridLinesNear(sheet, x, y)}
          onDelete={onDelete} onEdit={onEdit} onGuides={setGuides}
          onDrop={(d) => {
            const at = cellAtPx(sheet, r.left + d.x, r.top + d.y);
            onMove(c.id, { ...at, size: { width: r.width, height: r.height } });
          }}
          onResizeEnd={(rect) => {
            // 缩放后的左上角落在哪一格、格内偏移多少（拖左 / 上边时起点格会变）；尺寸四舍五入成整数像素
            const at = cellAtPx(sheet, rect.left, rect.top);
            onResize(c.id, { ...at, size: { width: Math.round(rect.width), height: Math.round(rect.height) } });
          }} />
      ))}
      {guides && guides.x != null && <div className="chart-guide v" style={{ left: guides.x, top: guides.top, height: guides.bottom - guides.top }} />}
      {guides && guides.y != null && <div className="chart-guide h" style={{ top: guides.y, left: guides.left, width: guides.right - guides.left }} />}
      </div>
    </div>
  );
}
