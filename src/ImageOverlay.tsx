import { useEffect, useRef, useState } from "react";
import { getAPI } from "./univer";
import { getSheetZoom, getViewportScroll } from "./repaint";
import { useT } from "./i18n";

const HEADER_W = 50;
const HEADER_H = 24;

/** 引擎 API：没初始化好就返回 null，不在渲染期抛错。
 *  正式包没有 window.__SHEETPI__ 调试钩子，跟随滚动 / 缩放必须显式把这个传给 repaint 的读取函数 */
function safeAPI(): any {
  try { return getAPI() as any; } catch { return null; }
}

function prefixSize(sheet: any, kind: "row" | "col", count: number): number {
  let n = 0;
  for (let i = 0; i < count; i++) {
    try {
      n += kind === "row" ? Number(sheet.getRowHeight(i) ?? 24) : Number(sheet.getColumnWidth(i) ?? 88);
    } catch { n += kind === "row" ? 24 : 88; }
  }
  return n;
}

/** 固定网格坐标；滚动由 image-scroll 的 transform 跟随 */
function baseLayout(img: any, sheet: any) {
  let col = img.anchor?.col;
  let row = img.anchor?.row;
  let w = img.anchor?.width;
  let h = img.anchor?.height;
  let endCol = img.anchor?.toCol;
  let endRow = img.anchor?.toRow;
  if (col == null && img.range?.tl) {
    col = img.range.tl.nativeCol;
    row = img.range.tl.nativeRow;
    endCol = img.range.br?.nativeCol;
    endRow = img.range.br?.nativeRow;
    w = img.range.ext?.cx ? img.range.ext.cx / 9525 : undefined;
    h = img.range.ext?.cy ? img.range.ext.cy / 9525 : undefined;
  }
  if (col == null || row == null) return null;
  if (endCol != null) w = Math.max(10, prefixSize(sheet, "col", endCol) - prefixSize(sheet, "col", col));
  if (endRow != null) h = Math.max(10, prefixSize(sheet, "row", endRow) - prefixSize(sheet, "row", row));
  if (w == null || h == null) return null;
  return {
    left: HEADER_W + prefixSize(sheet, "col", col),
    top: HEADER_H + prefixSize(sheet, "row", row),
    width: Math.max(10, w), height: Math.max(10, h),
  };
}

export function ImageOverlay({ images, version }: { images: any[]; version: number }) {
  const { t } = useT();
  const layerRef = useRef<HTMLDivElement>(null);
  const [, setSwitch] = useState(0);
  // 工作表的缩放比例：图层整体按它缩放（以前不跟随缩放，缩放后图片的位置和大小就对不上格子）
  const [zoom, setZoom] = useState(() => getSheetZoom(safeAPI()));
  const zoomRef = useRef(zoom);

  // 只处理切换 sheet 的重渲染；滚动不进入 React
  useEffect(() => {
    let last = "";
    const check = () => {
      try {
        const sid = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.()?.getSheetId?.() ?? "";
        if (sid !== last) { last = sid; setSwitch((v) => v + 1); }
      } catch { /* ignore */ }
    };
    check();
    const t = window.setInterval(check, 500);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (!images.length) return;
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
  }, [images, version]);

  if (!images.length) return null;
  let sheet: any = null;
  try { sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.(); } catch { /* ignore */ }
  if (!sheet) return null;
  const sid = sheet.getSheetId?.();
  return (
    <div className="image-layer" aria-label={t("imgOverlay.sheetImages")} style={{ clipPath: `inset(${HEADER_H * zoom}px 48px 60px ${HEADER_W * zoom}px)` }}>
      <div className="image-scroll" ref={layerRef}>
        {images.filter((im) => im.sheetId === sid).map((im, i) => {
          const l = baseLayout(im, sheet);
          if (!l) return null;
          const ext = (im.extension || "png").replace("jpeg", "jpg");
          return (
            <img key={`${im.sheetId}-${i}-${version}`} className="sheet-image" alt=""
              data-image-key={`${im.sheetId}-${i}`}
              src={`data:image/${ext};base64,${im.base64}`}
              style={{ left: l.left, top: l.top, width: l.width, height: l.height }} />
          );
        })}
      </div>
    </div>
  );
}
