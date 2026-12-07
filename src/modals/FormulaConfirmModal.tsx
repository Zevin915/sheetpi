import type { Dispatch, SetStateAction } from "react";
import { useT } from "../i18n";

export type FormulaConfirmModalCtx = {
  formulaConfirm: { original: string; corrected: string; warnings: string[]; apply: (value: string, writeValues: boolean) => void };
  formulaWriteValues: boolean;
  setFormulaConfirm: Dispatch<SetStateAction<{ original: string; corrected: string; warnings: string[]; apply: (value: string, writeValues: boolean) => void; } | null>>;
  setFormulaWriteValues: Dispatch<SetStateAction<boolean>>;
  showToast: (msg: string) => void;
};

export function FormulaConfirmModal({ ctx }: { ctx: FormulaConfirmModalCtx }) {
  const { t } = useT();
  const { formulaConfirm, formulaWriteValues, setFormulaConfirm, setFormulaWriteValues, showToast } = ctx;
  return (
        <div className="modal-mask" onClick={() => setFormulaConfirm(null)}>
          <div className="modal formula-fix-modal" onClick={(e) => e.stopPropagation()}>
            <div className="dq-head">
              <div>
                <div className="dq-title">{t("formulaConfirm.title")}</div>
                <div className="dq-sub">{t("formulaConfirm.sub")}</div>
              </div>
              <button className="settings-close" title={t("common.close")} onClick={() => setFormulaConfirm(null)}>×</button>
            </div>
            <div className="formula-fix-body">
              <div className="formula-fix-label">{t("formulaConfirm.original")}</div>
              <pre className="formula-fix-code old">{formulaConfirm.original}</pre>
              <div className="formula-fix-label">{t("formulaConfirm.corrected")}</div>
              <pre className="formula-fix-code new">{formulaConfirm.corrected}</pre>
              {!!formulaConfirm.warnings.length && (
                <ul className="formula-fix-warnings">{formulaConfirm.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
              )}
              <label className="formula-fix-keep">
                <input type="checkbox" checked={!formulaWriteValues} onChange={(e) => setFormulaWriteValues(!e.target.checked)} />
                {t("formulaConfirm.keep")}
              </label>
              <div className="formula-fix-note">{t("formulaConfirm.note")}</div>
            </div>
            <div className="formula-fix-foot">
              <button onClick={() => setFormulaConfirm(null)}>{t("common.cancel")}</button>
              <button onClick={() => {
                const original = formulaConfirm.original;
                formulaConfirm.apply(original, formulaWriteValues);
                setFormulaConfirm(null);
              }}>{t("formulaConfirm.useOriginal")}</button>
              <button className="primary" onClick={() => {
                const corrected = formulaConfirm.corrected;
                formulaConfirm.apply(corrected, formulaWriteValues);
                setFormulaConfirm(null);
                showToast(t("formula.appliedFix"));
              }}>{t("formulaConfirm.useCorrected")}</button>
            </div>
          </div>
        </div>
  );
}
