import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { getAPI } from "../univer";
import { useT } from "../i18n";

/** 右下角悬浮方向球：小球点开变大球，鼠标距中心越远滚动越快，移出即停 */
export function DirectionBall({ showEdge, showBall, hidden }: { showEdge: boolean; showBall: boolean; hidden?: boolean }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const vec = useRef({ x: 0, y: 0 });
  const rafRef = useRef<number | undefined>(undefined);
  const lastStepRef = useRef(0);
  const visibleSheets = () => {
    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      return { wb, list: (wb?.getSheets?.() ?? []).filter((s: any) => Number(s.getHiddenState?.() ?? 0) === 0) };
    } catch { return { wb: null, list: [] as any[] }; }
  };
  const jumpSheet = (dir: -1 | 1) => {
    const { wb, list } = visibleSheets();
    if (!wb || !list.length) return;
    wb.setActiveSheet(dir < 0 ? list[0] : list[list.length - 1]);
  };
  const stepSheet = (dir: -1 | 1) => {
    const { wb, list } = visibleSheets();
    if (!wb || !list.length) return;
    const active = wb.getActiveSheet?.()?.getSheetId?.();
    const idx = Math.max(0, list.findIndex((s: any) => s.getSheetId?.() === active));
    const next = Math.max(0, Math.min(list.length - 1, idx + dir));
    wb.setActiveSheet(list[next]);
  };

  const jumpEdge = (dir: "up" | "down" | "left" | "right") => {
    try {
      const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
      if (!sheet) return;
      const st = sheet.getScrollState?.() ?? { sheetViewStartRow: 0, sheetViewStartColumn: 0 };
      const r = st.sheetViewStartRow ?? 0;
      const c = st.sheetViewStartColumn ?? 0;
      const lastRow = Math.max(0, Number(sheet.getLastRow?.() ?? 0));
      const lastCol = Math.max(0, Number(sheet.getLastColumn?.() ?? 0));
      const nr = dir === "up" ? 0 : dir === "down" ? lastRow : r;
      const nc = dir === "left" ? 0 : dir === "right" ? lastCol : c;
      sheet.scrollToCell(nr, nc, 0);
    } catch { /* ignore */ }
  };

  useEffect(() => {
    if (!open) return;
    let sheet: any;
    try { sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.(); } catch { /* ignore */ }
    if (!sheet) return;
    const lastRow = Math.max(0, Number(sheet.getLastRow?.() ?? 0));
    const lastCol = Math.max(0, Number(sheet.getLastColumn?.() ?? 0));
    const tick = (t: number) => {
      rafRef.current = window.requestAnimationFrame(tick);
      if (t - lastStepRef.current < 45) return;
      lastStepRef.current = t;
      const { x, y } = vec.current;
      const mag = Math.min(1, Math.hypot(x, y));
      if (mag < 0.06) return;
      const speed = Math.min(1, (mag - 0.06) / 0.94);
      const stepY = Math.round((1 + speed * 16) * (y < 0 ? -1 : 1));
      const stepX = Math.round((1 + speed * 10) * (x < 0 ? -1 : 1));
      let st: any;
      try { st = sheet.getScrollState?.(); } catch { /* ignore */ }
      if (!st) return;
      const r = st.sheetViewStartRow ?? 0;
      const c = st.sheetViewStartColumn ?? 0;
      const nr = Math.max(0, Math.min(lastRow, r + stepY));
      const nc = Math.max(0, Math.min(lastCol, c + stepX));
      if (nr === r && nc === c) return;
      try { sheet.scrollToCell(nr, nc, 0); } catch { /* ignore */ }
    };
    rafRef.current = window.requestAnimationFrame(tick);
    return () => { if (rafRef.current) window.cancelAnimationFrame(rafRef.current); };
  }, [open]);

  const collapse = () => {
    setOpen(false);
    vec.current = { x: 0, y: 0 };
    if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
  };

  const onMove = (e: ReactMouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const nx = ((e.clientX - (r.left + r.width / 2)) / (r.width / 2)) * 0.98;
    const ny = ((e.clientY - (r.top + r.height / 2)) / (r.height / 2)) * 0.98;
    vec.current = { x: Math.max(-1, Math.min(1, nx)), y: Math.max(-1, Math.min(1, ny)) };
  };

  // 打开右侧面板时自动隐藏方向舵（设置可关）；隐藏前先收起展开态，避免残留
  useEffect(() => { if (hidden) setOpen(false); }, [hidden]);

  return (
    <>
      {showEdge && createPortal(
        <div className="edge-nav">
          <button className="edge-nav-btn" title={t("nav.firstSheet")} onClick={() => jumpSheet(-1)}>
            <svg viewBox="0 0 24 24"><polyline points="14 5 6 12 14 19" /><polyline points="21 5 13 12 21 19" /></svg>
          </button>
          <button className="edge-nav-btn" title={t("nav.prevSheet")} onClick={() => stepSheet(-1)}>
            <svg viewBox="0 0 24 24"><polyline points="15 5 7 12 15 19" /></svg>
          </button>
          <button className="edge-nav-btn" title={t("nav.nextSheet")} onClick={() => stepSheet(1)}>
            <svg viewBox="0 0 24 24"><polyline points="9 5 17 12 9 19" /></svg>
          </button>
          <button className="edge-nav-btn" title={t("nav.lastSheet")} onClick={() => jumpSheet(1)}>
            <svg viewBox="0 0 24 24"><polyline points="3 5 11 12 3 19" /><polyline points="10 5 18 12 10 19" /></svg>
          </button>
        </div>,
        document.body,
      )}
      {showBall && !hidden && createPortal(
        open ? (
          <div className="nav-ball big" onMouseMove={onMove} onMouseLeave={collapse} title={t("nav.hint")}>
            <div className="nav-ball-center" />
            <div className="nav-ball-hint">{t("nav.ballHint")}</div>
          </div>
        ) : (
          <div className="nav-dock">
            <button className="nav-tri up" title={t("nav.topOfData")} onClick={() => jumpEdge("up")}>▲</button>
            <button className="nav-tri down" title={t("nav.bottomOfData")} onClick={() => jumpEdge("down")}>▼</button>
            <button className="nav-tri left" title={t("nav.leftOfData")} onClick={() => jumpEdge("left")}>◀</button>
            <button className="nav-tri right" title={t("nav.rightOfData")} onClick={() => jumpEdge("right")}>▶</button>
            <button className="nav-ball" title={t("nav.title")}
              onMouseEnter={() => setOpen(true)}
              onClick={(e) => { e.stopPropagation(); setOpen(true); }}>◎</button>
          </div>
        ),
        document.body,
      )}
    </>
  );
}
