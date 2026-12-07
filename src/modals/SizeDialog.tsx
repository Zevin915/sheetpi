import type { Dispatch, SetStateAction } from "react";
import { useT } from "../i18n";

export type SizeDialogCtx = {
  applySizeDialog: () => Promise<void>;
  setSizeDlg: Dispatch<SetStateAction<{ target: "row" | "col"; value: number; range: string; } | null>>;
  sizeDialogFor: (target?: "row" | "col" | undefined) => { target: "row" | "col"; value: number; range: string; } | null;
  sizeDlg: { target: "row" | "col"; value: number; range: string };
};

export function SizeDialog({ ctx }: { ctx: SizeDialogCtx }) {
  const { t, tf } = useT();
  const { applySizeDialog, setSizeDlg, sizeDialogFor, sizeDlg } = ctx;
  return (
        <div className="modal-mask" onClick={() => setSizeDlg(null)}>
          <div className="modal daily-size-modal" onClick={(e) => e.stopPropagation()}>
            <div className="dq-head">
              <div>
                <div className="dq-title">{t("size.title")}</div>
                <div className="dq-sub">{tf("size.sub", { target: sizeDlg.target === "row" ? t("size.row") : t("size.col") })}</div>
              </div>
              <button className="settings-close" title={t("size.close")} onClick={() => setSizeDlg(null)}>×</button>
            </div>
            <div className="daily-size-body">
              <div className="daily-size-tabs" role="tablist">
                <button type="button" className={"daily-size-tab" + (sizeDlg.target === "row" ? " on" : "")}
                  onClick={() => setSizeDlg(sizeDialogFor("row") ?? sizeDlg)}>{t("size.rowTab")}</button>
                <button type="button" className={"daily-size-tab" + (sizeDlg.target === "col" ? " on" : "")}
                  onClick={() => setSizeDlg(sizeDialogFor("col") ?? sizeDlg)}>{t("size.colTab")}</button>
              </div>
              <label className="daily-size-row">
                <span>{sizeDlg.target === "row" ? tf("size.rowHeight", { cur: sizeDlg.range }) : tf("size.colWidth", { cur: sizeDlg.range })}</span>
                <input type="number" className="input daily-size-input" autoFocus
                  min={sizeDlg.target === "row" ? 10 : 20} max={sizeDlg.target === "row" ? 400 : 800}
                  value={sizeDlg.value}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    setSizeDlg((p) => (p ? { ...p, value: Number.isFinite(n) ? n : 0 } : p));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") { e.preventDefault(); void applySizeDialog(); }
                    if (e.key === "Escape") setSizeDlg(null);
                  }}
                />
                <span className="daily-size-unit">{t("size.unit")}</span>
              </label>
              <div className="daily-size-note">{tf("size.note", { range: sizeDlg.target === "row" ? t("size.rowRange") : t("size.colRange"), target: sizeDlg.target === "row" ? t("size.row") : t("size.col") })}</div>
            </div>
            <div className="formula-fix-foot">
              <button onClick={() => setSizeDlg(null)}>{t("common.cancel")}</button>
              <button className="primary" onClick={() => void applySizeDialog()}>{t("common.ok")}</button>
            </div>
          </div>
        </div>
  );
}
