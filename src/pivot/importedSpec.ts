// 透视 v2（PV2-2）：导入透视表 → PivotSpec 的转换判定器。
// 蓝本：docs/plan-20261216-pivot-interactive.md §2.1（判定表 12 条，glm-5.4 终审版）。
//
// 输入 PB-2 的 ParsedPivot + 少量快照上下文，机械化判定「能不能按 v1 的 spec/compute/render
// 链路重排」；全部通过才产出 spec（应用内刷新走它，PV2-4 改档写回也以它为前置），
// 任何一条不满足都给逐条原因（宁可只读，不可错刷）。
//
// 判定顺序（蓝本 §2.1）：1-11 只读部件文本，先算（便宜、可单测、给用户的原因也最具体）；
// 12 需要快照上下文（工作表清单 / 源表头），放最后。ctx 里缺的部分跳过对应子检查——
// 调用方（refreshPivot）在自己的流程里补齐：表存在性在解析源之前查，表头对账读到源网格之后做。
//
// 纯函数、无副作用，Node 测试与浏览器共用。

import { tIn, type Lang } from "../i18n";
import { checkCalcFields, isCalcFormulaSupported, type PivotCalcFieldDef } from "./calcField";
import { defaultValueCaption, normalizeShowDataAs, pivotSharedItemText, type PivotCalcFieldSpec, type PivotFilterSelection, type PivotSpec, type PivotValueSpec } from "./model";
import { isA1Ref, type ParsedPivot, type ParsedPivotField, type PivotRecalcIssueKind } from "./parse";

/** 判定不通过的原因类别：PB-2 的五类（判定表第 1 条透传）+ v2 判定表 2-12 条的新类别 */
export type ImportedSpecIssueKind =
  | PivotRecalcIssueKind
  | "layout-not-compact"        // 第 2 条：非紧凑布局
  | "subtotal-below"            // 第 3 条：小计在下方
  | "multi-col-fields"          // 第 4 条：多列字段
  | "value-field-position"      // 第 5 条：值字段占位落位
  | "hidden-or-reordered-items" // 第 6 条：隐藏项 / 自定义项序
  | "non-default-subtotal"      // 第 7 条：小计方式不是默认档
  | "subtotal-switch-mixed"     // 第 8 条：各字段小计开关不一致
  | "multi-row-no-subtotal"     // 第 9 条：多级行且关闭小计
  | "inner-row-field-split"     // 第 10 条：内层行字段分列显示
  | "page-field-filtered"       // 第 11 条：页字段带筛选（含 firstHeaderRow>1）
  | "value-count-unsupported"   // 第 12 条：值字段个数不在 1-10
  | "source-ref-invalid"        // 第 12 条：源区域引用非法
  | "source-sheet-missing"      // 第 12 条：源工作表不存在
  | "source-header-mismatch";   // 第 12 条：源表头与字段名指纹不符

export interface ImportedSpecIssue {
  kind: ImportedSpecIssueKind;
  /** 蓝本 §2.1 判定表行号（1-12） */
  rule: number;
  /** 相关字段名（能定位到就带） */
  field?: string;
  /** 细节（列数 / 属性名 / ref 等原值） */
  detail?: string;
  /** groupedField：分组类型（第 1 条透传 PB-2 的原因时带上） */
  groupKind?: "date" | "numeric" | "other";
}

export interface ImportedSpecContext {
  /** 当前工作簿全部工作表名（源表按 sheetIds 跟随改名后的名字；缺省跳过表存在性检查） */
  sheetNames?: string[];
  /** 源区域首行表头（与缓存字段名逐位对账；缺省跳过表头检查） */
  sourceHeader?: string[] | null;
  /** 值字段标题缺失时的缺省标题语言（缺省 zh-CN） */
  lang?: Lang;
}

export type ImportedSpecConversion =
  | { ok: true; spec: PivotSpec; issues: [] }
  | { ok: false; spec: null; issues: ImportedSpecIssue[] };

/**
 * 页字段选中项解析（PV2-5，探针 scripts/probe-pv25-pagefield.ts 钉死的两层间接语义）：
 *  - 单选：pageField@item = pivotField <items> 列表里的位置 → <item@x> → sharedItems 下标 → 标签；
 *    项表恒等序时位置与 x 相等（探针 A4），乱序时经间接层解析（探针 D1）；
 *  - 多选（pivotField@multipleItemSelectionAllowed="1"、pageField 无 item）：选中 = 共享项全集 −
 *    h="1" 隐藏项（探针 C2），全可见 = （全部）→ null；
 *  - 无 item 且未开多选 = （全部）→ null；解析不了（越界 / 缺共享项 / 单选字段带隐藏项）返回 error。
 */
export function resolvePageFieldSelection(
  parsed: ParsedPivot,
  f: ParsedPivotField,
  pageIndex: number,
  blankLabel: string,
): { sel: PivotFilterSelection } | { error: string } {
  const item = parsed.pageFieldItems?.[pageIndex] ?? null;
  const shared = parsed.cacheSharedItems?.[f.index];
  const itemsX = f.itemsX;
  const xAtPos = (pos: number): number | undefined => (itemsX && itemsX.length > 0 ? itemsX[pos] : pos);
  const labelAt = (x: number): string | undefined => {
    const it = shared?.[x];
    if (!it) return undefined;
    if (it.kind === "m") return blankLabel;
    return pivotSharedItemText(it, blankLabel);
  };
  if (item !== null) {
    // 单选字段带 h="1" 隐藏项是非典型编码（Excel 单选只用 @item，不叠隐藏项）——保守只读
    if ((f.hiddenItemCount ?? 0) > 0) return { error: `单选页字段带 ${f.hiddenItemCount} 个隐藏项` };
    const x = xAtPos(item);
    if (x === undefined) return { error: `item=${item} 超出 <items>（共 ${itemsX?.length ?? 0} 项）` };
    const label = labelAt(x);
    if (label === undefined) return { error: `共享项下标 ${x} 不存在` };
    return { sel: label };
  }
  if (f.multipleItemSelection) {
    if (!shared || shared.length === 0) return { error: "多选编码但 sharedItems 无值清单" };
    const hidden = new Set<number>();
    (itemsX ?? []).forEach((x, pos) => {
      if (f.itemsHidden?.[pos]) hidden.add(x);
    });
    const labels: string[] = [];
    shared.forEach((_it, x) => {
      if (hidden.has(x)) return;
      const l = labelAt(x);
      if (l !== undefined) labels.push(l);
    });
    if (labels.length === shared.length) return { sel: null };
    return { sel: labels };
  }
  // 无选中：单选字段带 h="1" 隐藏项是非典型编码（Excel 单选用 @item，不用隐藏项）——保守只读
  if ((f.hiddenItemCount ?? 0) > 0) return { error: `单选页字段带 ${f.hiddenItemCount} 个隐藏项` };
  return { sel: null };
}

/**
 * 转换判定（蓝本 §2.1 判定表 12 条）：全部通过 → 给出等价的 PivotSpec；
 * 任一不满足 → 只读，issues 里是逐条原因（可能多条同时成立，按判定顺序排列）。
 */
export function convertImportedPivot(parsed: ParsedPivot, ctx: ImportedSpecContext = {}): ImportedSpecConversion {
  const issues: ImportedSpecIssue[] = [];
  const lang = ctx.lang ?? "zh-CN";
  const blankLabel = tIn(lang, "pivot.blankLabel");

  // 1. PB-2 五类既有判定：无分组 / 无计算字段 / 无 showDataAs≠normal / 聚合白名单 / 工作表源
  //    （PV2-7：白名单内计算字段的 issue 已由 parse.ts 收窄，白名单外的仍在这里透传）
  if (!parsed.recalc.supported) {
    for (const r of parsed.recalc.reasons) {
      issues.push({
        rule: 1,
        kind: r.kind,
        ...(r.field !== undefined ? { field: r.field } : {}),
        ...(r.detail !== undefined ? { detail: r.detail } : {}),
        ...(r.groupKind !== undefined ? { groupKind: r.groupKind } : {}),
      });
    }
  }
  // 1b. PV2-7（蓝本 §7.7「importedSpec.ts 放宽 calculatedField」）：公式在受限求值器白名单内的
  //     计算字段不再判只读（带进 spec 逐行求值）。结构性拒绝仍给原因：
  //     ① 计算字段放在行/列/页轴上（只能做值字段）；② 公式引用不可解 / 循环引用。
  const parsedCalcDefs: PivotCalcFieldDef[] = (parsed.calcFields ?? []).map((c) => ({ name: c.name, formula: c.formula }));
  const calcIdxSet = new Set((parsed.calcFields ?? []).map((c) => c.index));
  for (const f of [...parsed.rowFields, ...parsed.colFields, ...parsed.filterFields]) {
    if (f.calculated || calcIdxSet.has(f.index)) {
      issues.push({ rule: 1, kind: "calculatedField", field: f.name, detail: "只能作为值字段使用" });
    }
  }
  // 公式引用不可解 / 循环引用：只对白名单内（parse 未报 issue）的公式补查——白名单外的
  // parse.ts 已经给过 calculatedField 原因，这里再报会重复
  if (parsedCalcDefs.length > 0 && parsedCalcDefs.every((d) => isCalcFormulaSupported(d.formula))) {
    const dbFieldNames = parsed.sourceFields.filter((_, i) => !calcIdxSet.has(i));
    const calcErr = checkCalcFields(parsedCalcDefs, dbFieldNames, ctx.lang ?? "zh-CN");
    if (calcErr) {
      issues.push({ rule: 1, kind: "calculatedField", field: parsedCalcDefs.map((c) => c.name).join("、"), detail: calcErr });
    }
  }
  // 2. 紧凑布局（compact && compactData；F3 式「只写 outline」的根缺省仍是紧凑，不受影响）
  if (!(parsed.layoutFlags.compact && parsed.layoutFlags.compactData)) {
    issues.push({ rule: 2, kind: "layout-not-compact" });
  }
  // 3. 小计在上方（rowSubtotalTop && colSubtotalTop；无开启小计的字段时两者按 true）
  if (!(parsed.rowSubtotalTop && parsed.colSubtotalTop)) {
    issues.push({ rule: 3, kind: "subtotal-below" });
  }
  // 4. 列字段 ≤ 1（多列字段的静态排布 v1 不支持）
  if (parsed.cols.length > 1) {
    issues.push({ rule: 4, kind: "multi-col-fields", detail: String(parsed.cols.length) });
  }
  // 5. 值字段占位落位：colFields 里的 x=-2 必须在末位；rowFields 里不得出现 -2
  //   （ParsedPivot.cols 已去掉占位，这里用保留 -2 的 colAxisIndexes / rowAxisIndexes）
  const colRaw = parsed.colAxisIndexes ?? [];
  const dataPos = colRaw.indexOf(-2);
  if ((parsed.rowAxisIndexes ?? []).includes(-2) || (dataPos >= 0 && dataPos !== colRaw.length - 1)) {
    issues.push({ rule: 5, kind: "value-field-position" });
  }
  // 6. 行/列字段无隐藏项、无自定义项序。PV2-5 起页字段不再走这一条：页字段 <items> 的
  //    隐藏项与项序是选中项编码的一部分（@item / 多选隐藏项），由第 11 条的解析统一处理。
  for (const f of [...parsed.rowFields, ...parsed.colFields]) {
    if ((f.hiddenItemCount ?? 0) > 0 || f.itemsReordered) {
      issues.push({ rule: 6, kind: "hidden-or-reordered-items", field: f.name });
    }
  }
  // 7. 小计是默认档：开启小计的行字段只靠 defaultSubtotal，没有具体 *Subtotal 勾选
  for (const f of parsed.rowFields) {
    if (f.subtotals && (f.specificSubtotals?.length ?? 0) > 0) {
      issues.push({ rule: 7, kind: "non-default-subtotal", field: f.name, detail: (f.specificSubtotals ?? []).join(",") });
    }
  }
  // 8. 小计开关一致：外层行字段（第 1..n-1 个）全开或全关（v1 的 rowSubtotals 是全局布尔）
  const outerRowFields = parsed.rowFields.slice(0, Math.max(0, parsed.rowFields.length - 1));
  if (outerRowFields.length > 0) {
    const ons = outerRowFields.map((f) => f.subtotals);
    if (!(ons.every(Boolean) || ons.every((v) => !v))) {
      issues.push({ rule: 8, kind: "subtotal-switch-mixed" });
    }
  }
  // 9. 多行字段时行小计必须开
  if (parsed.rows.length >= 2 && !parsed.rowSubtotals) {
    issues.push({ rule: 9, kind: "multi-row-no-subtotal" });
  }
  // 10. 内层行字段保持并排：第 2 个起的行字段 compact（最外层不影响排布，不判）
  for (const f of parsed.rowFields.slice(1)) {
    if (!f.compact) {
      issues.push({ rule: 10, kind: "inner-row-field-split", field: f.name });
    }
  }
  // 11. 页字段（PV2-5 放开）：选中项按探针钉死的两层间接语义解析——单选 @item、多选隐藏项
  //     都转成 filterSelections；解析不了的（越界 / 缺共享项清单）仍然只读。
  //     ref 里含页字段行（firstHeaderRow > 1）依旧只读：那是另一种版式（v1 渲染不画 ref 内的页行）。
  const filterSelections: Record<string, PivotFilterSelection> = {};
  parsed.filterFields.forEach((f, i) => {
    const res = resolvePageFieldSelection(parsed, f, i, blankLabel);
    if ("error" in res) {
      issues.push({ rule: 11, kind: "page-field-filtered", field: f.name, detail: res.error });
    } else if (res.sel !== null) {
      filterSelections[f.name] = res.sel;
    }
  });
  if ((parsed.locationOffsets?.firstHeaderRow ?? 1) > 1) {
    issues.push({ rule: 11, kind: "page-field-filtered", detail: `firstHeaderRow=${parsed.locationOffsets?.firstHeaderRow}` });
  }

  // ---- 12. 源可用（需要快照上下文的检查放最后；ctx 缺的部分由调用方补齐） ----
  if (parsed.values.length < 1 || parsed.values.length > 10) {
    issues.push({ rule: 12, kind: "value-count-unsupported", detail: String(parsed.values.length) });
  }
  if (!parsed.source.ref || !isA1Ref(parsed.source.ref)) {
    issues.push({ rule: 12, kind: "source-ref-invalid", ...(parsed.source.ref ? { detail: parsed.source.ref } : {}) });
  }
  if (ctx.sheetNames && parsed.source.sheet && !ctx.sheetNames.includes(parsed.source.sheet)) {
    issues.push({ rule: 12, kind: "source-sheet-missing", field: parsed.source.sheet });
  }
  if (ctx.sourceHeader && parsed.sourceFields.length > 0) {
    // 表头与缓存字段名逐位对账（A 的 fingerprintMatches 同款口径：前 N 位相等）。
    // PV2-7：对账只对「源字段」（数据库字段）——计算字段不是源列，追加在 cacheFields 尾部
    const dbFields = parsed.sourceFields.filter((_, i) => !calcIdxSet.has(i));
    const header = ctx.sourceHeader;
    const match = dbFields.every((name, k) => header[k] !== undefined && String(header[k]) === name);
    if (!match) issues.push({ rule: 12, kind: "source-header-mismatch" });
  }

  // ---- PV2-6（蓝本 §4 联动效应 / §7.6）：判定第 1 条放宽——支持档 showDataAs 不再判只读。
  // parse 已只对不支持档（percentDiff / runTotal / index / parent 系等）报 issue；这里补
  // difference 档的基准可解性：baseField 必须是缓存里的行/列字段，baseItem 下标必须能解析成
  // sharedItems 的项标签（特殊值 1048832+ 的 previous/next 编码未对拍，先判只读——终审 R11 ◐）。
  const sdaResolved = new Map<number, { baseField?: string; baseItem?: string }>();
  parsed.values.forEach((v, vi) => {
    const sda = normalizeShowDataAs(v.showDataAs);
    if (sda !== "difference") return; // percent 档无基准可解性问题；normal/null（不支持档）已在 rule 1 处理
    const label = v.caption || v.field || "—";
    const rawBf = Number(v.baseField);
    if (!Number.isInteger(rawBf) || rawBf < 0 || rawBf >= parsed.sourceFields.length) {
      issues.push({ rule: 1, kind: "showDataAs", field: label, detail: `difference baseField=${v.baseField ?? "—"}` });
      return;
    }
    const bfName = parsed.sourceFields[rawBf];
    if (!parsed.rows.includes(bfName) && !parsed.cols.includes(bfName)) {
      issues.push({ rule: 1, kind: "showDataAs", field: label, detail: `difference baseField=${bfName}` });
      return;
    }
    const rawBi = Number(v.baseItem);
    const items = parsed.cacheFieldItems?.[rawBf] ?? [];
    if (!Number.isInteger(rawBi) || rawBi < 0 || rawBi >= items.length) {
      issues.push({ rule: 1, kind: "showDataAs", field: label, detail: `difference baseItem=${v.baseItem ?? "—"}` });
      return;
    }
    sdaResolved.set(vi, { baseField: bfName, baseItem: items[rawBi] });
  });

  if (issues.length > 0) return { ok: false, spec: null, issues };

  // ---- 全部通过：组装等价 spec ----
  // 值字段标题原样保留（Excel 改过名的不能被界面语言冲掉）；dataField 无 name 时才补缺省标题。
  // 值显示方式（PV2-6）：支持档原样带进 spec（聚合值之上的显示口径，刷新/改档/写回共用）。
  const values: PivotValueSpec[] = parsed.values.map((v, vi) => {
    const agg = v.agg ?? "sum";
    const caption = v.caption.trim() ? v.caption : defaultValueCaption(v.field, agg, lang);
    const sda = normalizeShowDataAs(v.showDataAs);
    const resolved = sdaResolved.get(vi);
    return {
      field: v.field,
      agg,
      caption,
      ...(sda && sda !== "normal" ? { showDataAs: sda } : {}),
      ...(resolved?.baseField !== undefined ? { baseField: resolved.baseField } : {}),
      ...(resolved?.baseItem !== undefined ? { baseItem: resolved.baseItem } : {}),
    };
  });
  // rowSubtotals：外层行字段的共同开关（第 8 条保证一致）；单行字段时取该字段自己的开关
  // （单字段的小计开关不影响 v1 渲染——compute 只在 level < R-1 出小计行——但改档写出时保真）。
  const rowSubtotals = outerRowFields.length > 0 ? outerRowFields[0].subtotals : (parsed.rowFields[0]?.subtotals ?? false);
  // PV2-7：白名单内的计算字段带进 spec（值字段引用它们的字段名；compute 逐行求值成虚拟列）
  const calcFields: PivotCalcFieldSpec[] | undefined = parsedCalcDefs.length
    ? parsedCalcDefs.map((c) => ({ name: c.name, formula: c.formula }))
    : undefined;
  const spec: PivotSpec = {
    name: parsed.name,
    source: { sheet: parsed.source.sheet, ref: parsed.source.ref },
    host: { sheet: parsed.hostSheet, cell: parsed.host.cell },
    filters: [...parsed.filters],
    rows: [...parsed.rows],
    cols: [...parsed.cols],
    values,
    // 页字段选中项（PV2-5）：第 11 条解析出的 filterSelections；没有非空选中时不带该键（与旧 spec 同形）
    ...(Object.keys(filterSelections).length ? { filterSelections } : {}),
    ...(calcFields ? { calcFields } : {}),
    layout: "compact",
    rowSubtotals,
    rowGrandTotals: parsed.rowGrandTotals,
    colGrandTotals: parsed.colGrandTotals,
  };
  return { ok: true, spec, issues: [] };
}

/** 单条原因的界面文案（zh/en；第 1 条沿用 PB-2 的 pivot.info.reason.* 文案） */
export function importedSpecIssueText(issue: ImportedSpecIssue, lang: Lang = "zh-CN"): string {
  const fmt = (key: string, args: Record<string, string | number> = {}): string =>
    tIn(lang, key as Parameters<typeof tIn>[1]).replace(/\{(\w+)\}/g, (m, name: string) => (name in args ? String(args[name]) : m));
  switch (issue.kind) {
    case "groupedField": {
      const groupKey = issue.groupKind === "date" ? "date" : issue.groupKind === "numeric" ? "numeric" : "other";
      return fmt("pivot.info.reason.groupedField", { field: issue.field ?? "", group: tIn(lang, `pivot.info.group.${groupKey}` as Parameters<typeof tIn>[1]), detail: issue.detail ?? "" });
    }
    case "calculatedField":
      return fmt("pivot.info.reason.calculatedField", { field: issue.field ?? "", detail: issue.detail ?? "" });
    case "showDataAs":
      return fmt("pivot.info.reason.showDataAs", { field: issue.field ?? "", detail: issue.detail ?? "" });
    case "unsupportedAggregation":
      return fmt("pivot.info.reason.unsupportedAggregation", { field: issue.field ?? "", detail: issue.detail ?? "" });
    case "externalSource":
      return fmt("pivot.info.reason.externalSource");
    case "layout-not-compact":
      return fmt("pivot.refresh.pv2.reason.layoutNotCompact");
    case "subtotal-below":
      return fmt("pivot.refresh.pv2.reason.subtotalBelow");
    case "multi-col-fields":
      return fmt("pivot.refresh.pv2.reason.multiColFields", { n: issue.detail ?? "" });
    case "value-field-position":
      return fmt("pivot.refresh.pv2.reason.valueFieldPosition");
    case "hidden-or-reordered-items":
      return fmt("pivot.refresh.pv2.reason.hiddenOrReorderedItems", { field: issue.field ?? "" });
    case "non-default-subtotal":
      return fmt("pivot.refresh.pv2.reason.nonDefaultSubtotal", { field: issue.field ?? "" });
    case "subtotal-switch-mixed":
      return fmt("pivot.refresh.pv2.reason.subtotalSwitchMixed");
    case "multi-row-no-subtotal":
      return fmt("pivot.refresh.pv2.reason.multiRowNoSubtotal");
    case "inner-row-field-split":
      return fmt("pivot.refresh.pv2.reason.innerRowFieldSplit", { field: issue.field ?? "" });
    case "page-field-filtered":
      return issue.field
        ? fmt("pivot.refresh.pv2.reason.pageFieldFiltered", { field: issue.field })
        : fmt("pivot.refresh.pv2.reason.pageFieldFilteredRef");
    case "value-count-unsupported":
      return fmt("pivot.refresh.pv2.reason.valueCountUnsupported", { n: issue.detail ?? "" });
    case "source-ref-invalid":
      return fmt("pivot.refresh.pv2.reason.sourceRefInvalid", { ref: issue.detail ?? "" });
    case "source-sheet-missing":
      return fmt("pivot.refresh.pv2.reason.sourceSheetMissing", { sheet: issue.field ?? "" });
    case "source-header-mismatch":
      return fmt("pivot.refresh.pv2.reason.sourceHeaderMismatch");
  }
}

/** 多条原因拼一句（逐条原因用；「；」连接） */
export function importedSpecIssueTexts(issues: ImportedSpecIssue[], lang: Lang = "zh-CN"): string {
  const sep = lang === "zh-CN" ? "；" : "; ";
  return issues.map((i) => importedSpecIssueText(i, lang)).join(sep);
}

/** 只判定「能不能应用内刷新」（判定表 1-11 + 值字段个数 / ref 合法性；不含需要快照的表存在性与表头对账）。
 *  pivot-list 的 recalc 口径用它（蓝本 R23：AI 说的「可重算」必须和界面判定一致）。 */
export function judgeImportedRefreshable(parsed: ParsedPivot): { refreshable: boolean; issues: ImportedSpecIssue[] } {
  const res = convertImportedPivot(parsed, {});
  return { refreshable: res.ok, issues: res.issues };
}
