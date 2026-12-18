// ④2 画布项筛选弹层（2026-12-18）：选中行/列标签格 → 工具条「筛选」→ 值清单勾选 →
// spec.fieldFilters[field] 写回（applyPivotRespec 同一重算管线，调用方在 App）。
// 语义与页字段下拉一致：清单 = 源列去重标签（升序）；全选/未筛选 = 删键；至少保留一项
// （全部取消时「筛选」置灰并提示）。不做日期桥的对认界面——清单就是标签，写回原样。
import { useState } from "react";
import { useT } from "../i18n";
import { Popover } from "../ui/Popover";

export interface PivotLabelFilterProps {
  anchor: HTMLElement;
  field: string;
  /** 当前筛选（null/undefined = 全部） */
  selected: string[] | null;
  /** 全部可选项（源列去重标签，升序） */
  options: string[];
  onApply: (selected: string[]) => void;
  onClose: () => void;
}

export function PivotLabelFilter({ anchor, field, selected, options, onApply, onClose }: PivotLabelFilterProps) {
  const { t, tf } = useT();
  const [checked, setChecked] = useState<Set<string>>(() => new Set(selected === null || selected === undefined ? options : selected));
  const allChecked = options.length > 0 && checked.size === options.length;
  const noneChecked = checked.size === 0;
  const toggle = (item: string) =>
    setChecked((p) => {
      const n = new Set(p);
      if (n.has(item)) n.delete(item);
      else n.add(item);
      return n;
    });
  const toggleAll = () => setChecked(allChecked ? new Set<string>() : new Set(options));
  return (
    <Popover anchor={anchor} onClose={onClose} width={240} anchorLeaveClose={false} closeOutside>
      <div className="field-menu-head" data-testid="pivot-label-filter-title">{tf("pivot.pv2.labelFilter", { field })}</div>
      <div className="pivot-label-filter-list">
        <label className="pivot-label-filter-item" data-testid="pivot-label-filter-all">
          <input type="checkbox" checked={allChecked} onChange={toggleAll} />
          <span>{t("pivot.pv2.labelFilterAll")}</span>
        </label>
        {options.map((o) => (
          <label key={o} className="pivot-label-filter-item" data-filter-item={o}>
            <input type="checkbox" checked={checked.has(o)} onChange={() => toggle(o)} />
            <span>{o === "" ? t("pivot.blankLabel") : o}</span>
          </label>
        ))}
      </div>
      {noneChecked && <div className="pivot-label-filter-warn">{t("pivot.pv2.labelFilterFail")}</div>}
      <div className="pivot-label-filter-foot">
        <span>{tf("pivot.pv2.labelFilterApplied", { n: checked.size, m: options.length })}</span>
        <button className="pivot-sel-bar-btn" data-testid="pivot-label-filter-clear" onClick={() => { onApply([]); onClose(); }}
          disabled={!selected || selected.length === 0}>{t("pivot.pv2.labelFilterClear")}</button>
        <button className="pivot-sel-bar-btn" data-testid="pivot-label-filter-ok" disabled={noneChecked}
          onClick={() => { onApply(allChecked ? [] : options.filter((o) => checked.has(o))); onClose(); }}>
          {t("pivot.pv2.labelFilterOk")}
        </button>
      </div>
    </Popover>
  );
}
