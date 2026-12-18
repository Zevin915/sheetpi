/**
 * GETPIVOTDATA 中文标签层（透视 B-b / PB-6，规划 §5.2.7）。
 *
 * 装机 Univer 1.4.0 已自带 GETPIVOTDATA，但扫描标签写死英文（`Grand Total`、`" TOTAL"`、
 * `sum of ` 等前缀）。本文件用 SheetPi 自己的实现覆盖同名执行器：
 *  - 匹配路径照抄上游三条（plugin-BO47k05w.js:32093-32143）：表格列（tabular）、
 *    缩进祖先（compact + pd.l）、顺序兜底（sequential）；列字段列匹配、无行字段、
 *    总计行的辅助路径也一并保留；
 *  - 标签表同时认中文与英文：
 *      值字段标题 求和项:/计数项:/平均值项:/最大值项:/最小值项:（半角/全角冒号）
 *        ↔ Sum of / Count of / Average of / Max of / Min of（含上游其余英文前缀）；
 *      小计行 `<标签> 汇总` ↔ `<label> Total`；
 *      总计 `总计` ↔ `Grand Total`；
 *      日期分组字段 `年` ↔ `YEAR`。
 *  - 扫描上限维持上游的 200 行 × 50 列（v1 接受）。
 *
 * 覆盖方式：IFunctionService.registerExecutors 按 `func.name` 覆盖 Map 里的同名执行器
 * （FunctionService.registerExecutors 就是 `map.set(func.name, func)`），在
 * registerSheetPiFormulas（src/customFormulas.ts）末尾调用 registerSheetPiPivotData。
 * 注意：上游的 `Getpivotdata` 类没有从 @univerjs/engine-formula / preset-sheets-core
 * 导出（运行时实测），所以这里直接继承导出的 `BaseFunction` 并按上游行为实现。
 *
 * 纯函数部分（visiblePivotGet / pivotAggregateSourceName 等）不依赖 Univer 运行时，
 * Node 单测可以直接构造 reader 调用；registerSheetPiPivotData 只在浏览器里跑。
 */
import {
  BaseFunction,
  ErrorType,
  ErrorValueObject,
  IFunctionService,
  NullValueObject,
} from "@univerjs/preset-sheets-core";
import type { BaseValueObject, FunctionVariantType } from "@univerjs/preset-sheets-core";

/** 与上游一致的扫描上限（200 行 × 50 列，v1 接受） */
export const PIVOT_SCAN_ROW_LIMIT = 200;
export const PIVOT_SCAN_COLUMN_LIMIT = 50;

const PIVOT_TOTAL_SUFFIX_EN = " TOTAL";
/** 总计标签（中英）；匹配走 samePivotText（trim + 小写） */
const PIVOT_GRAND_TOTAL_LABELS = ["Grand Total", "总计"];
/** 日期分组字段名（中英） */
const PIVOT_YEAR_FIELDS = ["YEAR", "年"];
/**
 * 值字段标题前缀。英文按上游原表（小写匹配）；中文半角/全角冒号都认
 * （Excel 中文界面写「求和项:销售额」，WPS 部分场景用全角「：」）。
 */
const PIVOT_AGGREGATE_PREFIXES_ZH = [
  "求和项:",
  "求和项：",
  "计数项:",
  "计数项：",
  "平均值项:",
  "平均值项：",
  "最大值项:",
  "最大值项：",
  "最小值项:",
  "最小值项：",
];
const PIVOT_AGGREGATE_PREFIXES_EN = [
  "sum of ",
  "count of ",
  "average of ",
  "max of ",
  "min of ",
  "product of ",
  "count numbers of ",
  "stddev of ",
  "stddevp of ",
  "var of ",
];

/** 供测试/文档使用的接口形状（与上游 PivotCellReader 一致） */
export interface PivotCellReaderLike {
  text(row: number, column: number): string;
  leftPadding(row: number, column: number): number;
  value(row: number, column: number): unknown;
}

export interface PivotAnchorRange {
  startRow: number;
  startColumn: number;
}

type PivotFieldPair = [string, string];

// ---------- 标签匹配（中英双语） ----------

/**
 * 从值字段标题里剥出源字段名：`求和项:销售额` → `销售额`，`Sum of 销售额` → `销售额`。
 * 不是聚合标题时返回 null。
 */
export function pivotAggregateSourceName(caption: string): string | null {
  const text = caption.trim();
  if (!text) return null;
  for (const prefix of PIVOT_AGGREGATE_PREFIXES_ZH) {
    if (text.startsWith(prefix)) return text.slice(prefix.length).trim();
  }
  const lowerCaseText = text.toLowerCase();
  for (const prefix of PIVOT_AGGREGATE_PREFIXES_EN) {
    if (lowerCaseText.startsWith(prefix)) return text.slice(prefix.length).trim();
  }
  return null;
}

function samePivotDataField(visibleCaption: string, requestedField: string): boolean {
  if (samePivotText(visibleCaption, requestedField)) return true;
  const sourceName = pivotAggregateSourceName(visibleCaption);
  return sourceName != null && samePivotText(sourceName, requestedField);
}

function isGrandTotalLabel(label: string): boolean {
  return PIVOT_GRAND_TOTAL_LABELS.some((grand) => samePivotText(label, grand));
}

function isYearFieldName(field: string): boolean {
  return PIVOT_YEAR_FIELDS.some((year) => samePivotText(field, year));
}

/** 小计行标签：`<item> Total` 或 `<item> 汇总`（空格可有可无） */
function sameSubtotalLabel(label: string, itemText: string): boolean {
  const trimmed = label.trim();
  if (!trimmed) return false;
  if (samePivotText(trimmed, `${itemText} Total`)) return true;
  const compact = trimmed.replace(/[\s　]+/g, "");
  return samePivotText(compact, `${itemText}汇总`);
}

/** 无效的检索项：空串或以 Total/汇总 结尾的小计标签（照上游语义双语化） */
function isInvalidPivotItem(item: string): boolean {
  const text = item.trim();
  if (text.length === 0) return true;
  if (text.toUpperCase().endsWith(PIVOT_TOTAL_SUFFIX_EN)) return true;
  return text.replace(/[\s　]+/g, "").endsWith("汇总");
}

function parsePivotNumber(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

function samePivotText(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

// ---------- 扫描与匹配（照抄上游三条路径，标签双语） ----------

export function visiblePivotGet(
  reader: PivotCellReaderLike,
  anchorRange: PivotAnchorRange,
  dataField: string,
  fieldPairs: PivotFieldPair[],
): unknown | null {
  if (fieldPairs.some((pair) => isInvalidPivotItem(pair[1]))) return null;
  const startRow = anchorRange.startRow;
  const startColumn = anchorRange.startColumn;
  const maxRow = startRow + PIVOT_SCAN_ROW_LIMIT;
  const maxColumn = startColumn + PIVOT_SCAN_COLUMN_LIMIT;
  for (let headerRow = startRow; headerRow <= maxRow; headerRow++) {
    const dataColumn = findPivotDataColumn(reader, headerRow, startColumn, maxColumn, dataField);
    if (dataColumn == null) continue;
    const columnMatch = findPivotColumnItemMatch(reader, headerRow, dataColumn, maxRow, maxColumn, fieldPairs);
    const resolvedColumn = columnMatch?.column ?? dataColumn;
    const rowPairs = columnMatch == null ? fieldPairs : fieldPairs.filter((_, index) => index !== columnMatch.index);
    let row: number | null;
    if (rowPairs.length === 0) {
      // ⑤1（PB7-1 之一，2026-12-18）：裸查询（不带字段对）应返回该值字段的**总计值**。
      // 值标题写在锚点左上角（单值/多值 + 列字段布局）时旧路径把数据列落回标签列，
      // 读到「总计」文本。改为：总计列（表头带里的总计标签列）× 总计行的交点；
      // 没有列总计列（无列字段）时保持旧路径（值标题列 × 总计行）。
      const rowless = findRowlessPivotRow(reader, headerRow, startColumn, maxRow);
      if (rowless != null) return reader.value(rowless, resolvedColumn);
      const totalRow = findGrandTotalRow(reader, headerRow, startColumn, maxRow);
      const totalCol = findBareTotalColumn(reader, headerRow, startColumn, maxColumn, maxRow, dataField);
      if (totalRow != null && totalCol != null) return reader.value(totalRow, totalCol);
      row = totalRow;
    } else {
      row = findTabularPivotRow(reader, headerRow, startColumn, resolvedColumn, maxRow, rowPairs) ?? findHierarchyPivotRow(reader, headerRow, startColumn, maxRow, rowPairs);
    }
    if (row == null) return null;
    return reader.value(row, resolvedColumn);
  }
  return null;
}

/**
 * ⑤1（PB7-1）：裸查询的总计列——表头带（首数据行之前的行）里，值标题命中的**最后一列**
 * （标题按数据列重复写时，最后一列就是该字段的总计列，多值布局同款）或「总计 / Grand Total」
 * 标签所在列（单值布局标题只在左上角、总计列由标签定位）。两者取靠右的那个；都没有 → null
 * （调用方退回旧路径：值标题列 × 总计行）。
 */
function findBareTotalColumn(reader: PivotCellReaderLike, headerRow: number, startColumn: number, maxColumn: number, maxRow: number, dataField: string): number | null {
  const firstDataRow = findFirstPivotDataRow(reader, headerRow, startColumn, maxRow, maxColumn);
  const lastHeaderRow = firstDataRow != null && firstDataRow - 1 > headerRow ? firstDataRow - 1 : headerRow;
  let out: number | null = null;
  for (let row = headerRow; row <= lastHeaderRow; row++) {
    for (let column = startColumn + 1; column <= maxColumn; column++) {
      const text = reader.text(row, column);
      if (isGrandTotalLabel(text) || samePivotDataField(text, dataField)) out = column;
    }
  }
  return out;
}

function findPivotDataColumn(reader: PivotCellReaderLike, headerRow: number, startColumn: number, maxColumn: number, dataField: string): number | null {
  for (let column = startColumn; column <= maxColumn; column++) {
    if (samePivotDataField(reader.text(headerRow, column), dataField)) return column;
  }
  return null;
}

/**
 * 列字段把它的项渲染在第一条数据行上方的表头里；请求项命中后选数据列而不是行。
 */
function findPivotColumnItemMatch(
  reader: PivotCellReaderLike,
  headerRow: number,
  dataColumn: number,
  maxRow: number,
  maxColumn: number,
  fieldPairs: PivotFieldPair[],
): { index: number; column: number } | null {
  const firstDataRow = findFirstPivotDataRow(reader, headerRow, dataColumn, maxRow, maxColumn);
  if (firstDataRow == null) return null;
  const lastHeaderRow = firstDataRow - 1;
  if (dataColumn >= maxColumn || lastHeaderRow < headerRow) return null;
  for (let index = 0; index < fieldPairs.length; index++) {
    const item = fieldPairs[index][1];
    for (let row = headerRow; row <= lastHeaderRow; row++) {
      for (let column = dataColumn + 1; column <= maxColumn; column++) {
        if (samePivotText(reader.text(row, column), item)) return { index, column };
      }
    }
  }
  return null;
}

function findFirstPivotDataRow(reader: PivotCellReaderLike, headerRow: number, dataColumn: number, maxRow: number, maxColumn: number): number | null {
  for (let row = headerRow + 1; row <= maxRow; row++) {
    for (let column = dataColumn; column <= maxColumn; column++) {
      if (parsePivotNumber(reader.text(row, column)) != null) return row;
    }
  }
  return null;
}

/**
 * 没有行字段的透视表：值标题下面直接是唯一的值行，没有总计标签。
 */
function findRowlessPivotRow(reader: PivotCellReaderLike, headerRow: number, startColumn: number, maxRow: number): number | null {
  if (headerRow + 2 > maxRow) return null;
  if (pivotAggregateSourceName(reader.text(headerRow, startColumn)) == null) return null;
  if (parsePivotNumber(reader.text(headerRow + 1, startColumn)) == null) return null;
  if (reader.text(headerRow + 2, startColumn).trim().length > 0) return null;
  return headerRow + 1;
}

function findGrandTotalRow(reader: PivotCellReaderLike, headerRow: number, startColumn: number, maxRow: number): number | null {
  for (let row = headerRow + 1; row <= maxRow; row++) {
    if (isGrandTotalLabel(reader.text(row, startColumn))) return row;
  }
  return null;
}

/**
 * 表格布局（tabular）：字段名重复做表头、项做行标签，小计开启时下面跟
 * `<item> Total` / `<item> 汇总` 行。
 */
function findTabularPivotRow(
  reader: PivotCellReaderLike,
  headerRow: number,
  startColumn: number,
  dataColumn: number,
  maxRow: number,
  fieldPairs: PivotFieldPair[],
): number | null {
  const [field, item] = fieldPairs[0];
  const itemText = item.trim();
  let fieldColumn: number | null = null;
  for (let column = startColumn; column <= dataColumn; column++) {
    if (samePivotText(reader.text(headerRow, column), field)) {
      fieldColumn = column;
      break;
    }
  }
  if (fieldColumn == null) return null;
  let matchedRow: number | null = null;
  for (let row = headerRow + 1; row <= maxRow; row++) {
    if (samePivotText(reader.text(row, fieldColumn), itemText)) {
      matchedRow = row;
      break;
    }
  }
  if (matchedRow == null) return null;
  for (let row = matchedRow + 1; row <= maxRow; row++) {
    const label = reader.text(row, fieldColumn).trim();
    if (label.length === 0) continue;
    if (sameSubtotalLabel(label, itemText)) return row;
    break;
  }
  return matchedRow;
}

function findHierarchyPivotRow(
  reader: PivotCellReaderLike,
  headerRow: number,
  startColumn: number,
  maxRow: number,
  fieldPairs: PivotFieldPair[],
): number | null {
  if (hasPivotIndentation(reader, headerRow, startColumn, maxRow)) {
    return findIndentedPivotRow(reader, headerRow, startColumn, maxRow, fieldPairs);
  }
  return findSequentialPivotRow(reader, headerRow, startColumn, maxRow, fieldPairs);
}

/**
 * 紧凑布局用左内边距（pd.l）编码行祖先，只有缩进的标签才是当前行的祖先。
 */
function hasPivotIndentation(reader: PivotCellReaderLike, headerRow: number, startColumn: number, maxRow: number): boolean {
  for (let row = headerRow + 1; row <= maxRow; row++) {
    if (reader.text(row, startColumn).trim().length === 0) return false;
    if (reader.leftPadding(row, startColumn) > 0) return true;
  }
  return false;
}

function findIndentedPivotRow(
  reader: PivotCellReaderLike,
  headerRow: number,
  startColumn: number,
  maxRow: number,
  fieldPairs: PivotFieldPair[],
): number | null {
  const ancestors: { padding: number; label: string }[] = [];
  for (let row = headerRow + 1; row <= maxRow; row++) {
    const label = reader.text(row, startColumn);
    if (label.trim().length === 0) continue;
    const padding = reader.leftPadding(row, startColumn);
    while (ancestors.length > 0 && ancestors[ancestors.length - 1].padding >= padding) ancestors.pop();
    ancestors.push({ padding, label });
    if (fieldPairs.every((pair) => ancestors.some((ancestor) => samePivotText(ancestor.label, pair[1])))) return row;
  }
  return null;
}

/**
 * 非缩进布局的顺序兜底：每个字段记住最后命中的项，要求所有请求项在同一行激活。
 */
function findSequentialPivotRow(
  reader: PivotCellReaderLike,
  headerRow: number,
  startColumn: number,
  maxRow: number,
  fieldPairs: PivotFieldPair[],
): number | null {
  const active = fieldPairs.map(() => null as string | null);
  for (let row = headerRow + 1; row <= maxRow; row++) {
    const label = reader.text(row, startColumn).trim();
    if (label.length === 0) continue;
    fieldPairs.forEach((pair, index) => {
      if (!samePivotText(label, pair[1].trim())) return;
      active[index] = pair[1].trim();
      if (!isYearFieldName(pair[0])) clearYearItems(active, fieldPairs);
    });
    if (fieldPairs.every((pair, index) => {
      const activeItem = active[index];
      return activeItem != null && samePivotText(activeItem, pair[1].trim());
    })) return row;
  }
  return null;
}

function clearYearItems(active: (string | null)[], fieldPairs: PivotFieldPair[]): void {
  fieldPairs.forEach((pair, index) => {
    if (isYearFieldName(pair[0])) active[index] = null;
  });
}

// ---------- Univer 运行时 reader 与执行器 ----------

/** 照上游 PivotCellReader：运行时值优先，缩进读 cellData 里存量的样式 */
class PivotCellReader implements PivotCellReaderLike {
  private _styles: any;

  constructor(private _anchor: any) {
    this._styles = _anchor.getCurrentStylesData?.();
  }

  text(row: number, column: number): string {
    const cell = this._readCell(row, column);
    if ((cell as any)?.v == null) return "";
    return String((cell as any).v);
  }

  leftPadding(row: number, column: number): number {
    const cell = this._storedCell(row, column);
    if (cell == null) return 0;
    const style = typeof (cell as any).s === "object" && (cell as any).s != null
      ? (cell as any).s
      : this._styles?.getStyleByCell?.(cell);
    const padding = style?.pd?.l;
    return typeof padding === "number" ? padding : 0;
  }

  value(row: number, column: number): BaseValueObject {
    const cell = this._readCell(row, column);
    if (cell == null) return NullValueObject.create();
    return this._anchor.getCellValueObject(cell);
  }

  private _readCell(row: number, column: number): any {
    return this._anchor.getCurrentRuntimeSheetData?.()?.getValue(row, column) ?? this._storedCell(row, column);
  }

  private _storedCell(row: number, column: number): any {
    return this._anchor.getCurrentActiveSheetData?.()?.cellData.getValue(row, column) ?? null;
  }
}

/**
 * SheetPi 版 GETPIVOTDATA：与上游同名（name="GETPIVOTDATA"），覆盖注册后生效。
 */
export class SheetPiGetpivotdata extends BaseFunction {
  minParams = 2;
  maxParams = 254;
  needsReferenceObject = true;

  constructor(name: string = "GETPIVOTDATA") {
    super(name);
  }

  calculate(...variants: FunctionVariantType[]): BaseValueObject {
    if (variants.length < 2 || variants.length % 2 !== 0) return ErrorValueObject.create(ErrorType.VALUE);
    const anchor = variants[1] as any;
    if (typeof anchor?.isReferenceObject !== "function" || !anchor.isReferenceObject()) return ErrorValueObject.create(ErrorType.VALUE);
    const reference = anchor;
    const range = reference.getRangePosition();
    if (range.startRow !== range.endRow || range.startColumn !== range.endColumn) return ErrorValueObject.create(ErrorType.VALUE);
    const fieldPairs: PivotFieldPair[] = [];
    for (let index = 2; index < variants.length; index += 2) {
      fieldPairs.push([this._textArgument(variants[index]), this._textArgument(variants[index + 1])]);
    }
    const result = visiblePivotGet(new PivotCellReader(reference), range, this._textArgument(variants[0]).trim(), fieldPairs);
    return (result as BaseValueObject) ?? ErrorValueObject.create(ErrorType.REF);
  }

  private _textArgument(variant: FunctionVariantType): string {
    let valueObject: any = variant;
    if (typeof (variant as any)?.isReferenceObject === "function" && (variant as any).isReferenceObject()) {
      valueObject = (variant as any).getCellByPosition();
    }
    if (typeof valueObject?.isArray === "function" && valueObject.isArray()) valueObject = valueObject.getFirstCell();
    const value = valueObject?.getValue?.();
    return value == null ? "" : String(value);
  }
}

/**
 * 覆盖注册：拿 IFunctionService，把同名执行器换成 SheetPi 版。
 * FunctionService.registerExecutors 是按 `func.name` 的 Map.set，后注册覆盖先注册；
 * 时机放在 registerSheetPiFormulas（src/customFormulas.ts）末尾，任何 GETPIVOTDATA
 * 公式计算之前。返回是否覆盖成功（供探针/日志）。
 */
export function registerSheetPiPivotData(api: any): boolean {
  try {
    const injector = api?._injector ?? (typeof api?.__getInjector === "function" ? api.__getInjector() : null);
    const service = injector?.get?.(IFunctionService);
    if (!service || typeof service.registerExecutors !== "function") return false;
    const ours = new SheetPiGetpivotdata();
    service.registerExecutors(ours);
    // 上游 FormulaController 在首个工作簿实例化时才构造，并整表重注册（含英文标签版
    // GETPIVOTDATA），时序上会盖掉上面的覆盖——PB-7 实测：中文「总计」裸查询返回 #REF!，
    // 显式字段对查询因路径与语言无关仍可用，掩盖了这一点。修法：包一层 registerExecutors，
    // 此后任何人（含上游整表注册）再注册 GETPIVOTDATA，都立刻替换回 SheetPi 版（幂等）。
    const serviceAny = service as any;
    if (!serviceAny.__sheetPiPivotGuard) {
      const orig = service.registerExecutors.bind(service);
      const guard = (...functions: any[]) => {
        orig(...functions);
        if (functions.some((func) => func?.name === "GETPIVOTDATA" && !(func instanceof SheetPiGetpivotdata))) {
          orig(ours);
        }
      };
      service.registerExecutors = guard as typeof service.registerExecutors;
      serviceAny.__sheetPiPivotGuard = true;
    }
    // 若已有公式算过一遍，清掉该函数的 AST 缓存键，让下一次计算走新执行器
    try {
      service.deleteFormulaAstCacheKey?.("GETPIVOTDATA");
    } catch { /* 没有缓存时忽略 */ }
    return typeof service.hasExecutor === "function" ? !!service.hasExecutor("GETPIVOTDATA") : true;
  } catch (e) {
    console.warn("[SheetPi] GETPIVOTDATA 中文标签层注册失败", e);
    return false;
  }
}
