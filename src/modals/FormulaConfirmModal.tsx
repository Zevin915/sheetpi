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
                <div className="dq-title">公式修正确认</div>
                <div className="dq-sub">检测到可自动修正的格式问题，确认后才会写入单元格。</div>
              </div>
              <button className="settings-close" title={t("common.close")} onClick={() => setFormulaConfirm(null)}>×</button>
            </div>
            <div className="formula-fix-body">
              <div className="formula-fix-label">原公式</div>
              <pre className="formula-fix-code old">{formulaConfirm.original}</pre>
              <div className="formula-fix-label">修正后</div>
              <pre className="formula-fix-code new">{formulaConfirm.corrected}</pre>
              {!!formulaConfirm.warnings.length && (
                <ul className="formula-fix-warnings">{formulaConfirm.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
              )}
              <label className="formula-fix-keep">
                <input type="checkbox" checked={!formulaWriteValues} onChange={(e) => setFormulaWriteValues(!e.target.checked)} />
                保留公式（取消勾选则只写入计算结果值）
              </label>
              <div className="formula-fix-note">说明：PIVOT/WHERE 的第 6 个参数是“数值化”，不是“保留公式”。是否保留公式由这里控制。</div>
            </div>
            <div className="formula-fix-foot">
              <button onClick={() => setFormulaConfirm(null)}>取消</button>
              <button onClick={() => {
                const original = formulaConfirm.original;
                formulaConfirm.apply(original, formulaWriteValues);
                setFormulaConfirm(null);
              }}>仍用原公式</button>
              <button className="primary" onClick={() => {
                const corrected = formulaConfirm.corrected;
                formulaConfirm.apply(corrected, formulaWriteValues);
                setFormulaConfirm(null);
                showToast(t("formula.appliedFix"));
              }}>使用修正公式</button>
            </div>
          </div>
        </div>
  );
}
