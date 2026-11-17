import { useEffect, useState } from "react";
import { getAPI } from "./univer";

const HEADER_W = 50;
const HEADER_H = 24;

function prefixSize(sheet: any, kind: "row" | "col", count: number): number {
  let n = 0;
  for (let i = 0; i < count; i++) {
    try {
      n += kind === "row" ? Number(sheet.getRowHeight(i) ?? 24) : Number(sheet.getColumnWidth(i) ?? 88);
    } catch { n += kind === "row" ? 24 : 88; }
  }
  return n;
}

function layoutFor(img: any, sheet: any, vw: number, vh: number) {
  const scroll = sheet?.getScrollState?.() ?? {};
  const startRow = Number(scroll.sheetViewStartRow ?? 0);
  const startCol = Number(scroll.sheetViewStartColumn ?? 0);
  const offX = Number(scroll.offsetX ?? 0);
  const offY = Number(scroll.offsetY ?? 0);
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
  const x = HEADER_W + prefixSize(sheet, "col", col) - prefixSize(sheet, "col", startCol) + offX;
  const y = HEADER_H + prefixSize(sheet, "row", row) - prefixSize(sheet, "row", startRow) + offY;
  if (endCol != null) w = Math.max(10, prefixSize(sheet, "col", endCol) - prefixSize(sheet, "col", col));
  if (endRow != null) h = Math.max(10, prefixSize(sheet, "row", endRow) - prefixSize(sheet, "row", row));
  if (w == null || h == null) return null;
  if (x + w < 0 || y + h < 0 || x > vw || y > vh) return null;
  return { left: x, top: y, width: Math.max(10, w), height: Math.max(10, h) };
}

export function ImageOverlay({ images, version }: { images: any[]; version: number }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!images.length) return;
    const t = window.setInterval(() => setTick((v) => v + 1), 300);
    return () => window.clearInterval(t);
  }, [images.length]);
  if (!images.length) return null;
  let sheet: any = null;
  try { sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.(); } catch { /* ignore */ }
  if (!sheet) return null;
  const sid = sheet.getSheetId?.();
  const wrap = document.querySelector(".grid-wrap");
  const vw = wrap?.clientWidth ?? 1000, vh = wrap?.clientHeight ?? 600;
  return (
    <div className="image-layer" aria-label="工作表图片">
      {images.filter((im) => im.sheetId === sid).map((im, i) => {
        const l = layoutFor(im, sheet, vw, vh);
        if (!l) return null;
        const ext = (im.extension || "png").replace("jpeg", "jpg");
        return (
          <img key={`${im.sheetId}-${i}-${version}`} className="sheet-image" alt=""
            src={`data:image/${ext};base64,${im.base64}`}
            style={{ left: l.left, top: l.top, width: l.width, height: l.height }} />
        );
      })}
    </div>
  );
}
