// 透视表创建（B-b / PB-3）：会话内透视表记录 + 保存时写出（attachCreatedPivots）
//                  + 创建 / 应用内刷新 API（PB-4 UI、PB-5 AI 调用）。
//
// 分层：
//  - 纯函数部分（不依赖 DOM / Univer，Node 测试可直接 import）：
//      会话记录表、从快照抽取源网格 / 表头校验、attachCreatedPivots、保存输出信息。
//  - 浏览器 API（动态 import ../univer、../appHelpers，Node 不执行）：
//      createPivotTable、refreshPivot、readPivotSourceGrid。
//
// 说明：PB-2 正在并行扩展 src/pivot/parse.ts；本文件不修改也不复制其解析逻辑。
// 导入透视表的结构化解析字段需求见 docs/pivot-b-report.md（PB-3 节「给 PB-2 的接口需求」）。
import JSZip from "jszip";
import { getLang, tIn, type Lang } from "../i18n";
import { normalizeNumericText } from "../numeric";
import {
  excelSerialToIsoStamp,
  isPivotErrorCell,
  parseCellRef,
  parseRangeRef,
  pivotError,
  pivotFilterSelectionActive,
  pivotLabelMatchesItem,
  rangeRefFromSize,
  cellRef,
  type PivotCellValue,
  type PivotDateOrder,
  type PivotFilterSelection,
  type PivotGrid,
  type PivotSpec,
} from "./model";
import { parseA1Span, parsePivotsFromRaw, type ParsedPivot, type PivotRawLike, type PivotTableStyleInfo } from "./parse";
import { convertImportedPivot, importedSpecIssueTexts, type ImportedSpecIssue } from "./importedSpec";
import { columnDateOrder, pivotAxisLabels, type PivotComputeResult } from "./compute";
import {
  pivotAreaSignature,
  pivotHeaderSignature,
  renderPivotFromGrid,
  type PivotHeaderCellSnapshot,
  type PivotRenderCell,
  type PivotRenderResult,
  type PivotRenderStyle,
  type PivotRenderValue,
} from "./render";
import { attachPivotPackage } from "./xml";
import { checkPivotPackage } from "./packageCheck";
import type { PivotRaw } from "./preserve";

/* =====================================================================
 * 1. 会话记录（按工作簿 unit id）
 * ===================================================================== */

export interface PivotSessionDef {
  /** 创建时的透视表描述（host.sheet 已是实际新表名） */
  spec: PivotSpec;
  /** 表头区指纹（相对宿主左上角，0 基）：保存时撤销联动校验用 */
  header: PivotHeaderCellSnapshot[];
  headerRows: number;
  /** 上次渲染的总行数 / 总列数（刷新时清旧区域用） */
  rows: number;
  cols: number;
  /** 宿主表 id（会话内改名跟随用） */
  hostSheetId?: string;
  /** PV2-4（蓝本 §2.2）：登记来源。缺省 = 本会话创建；"imported" = 导入表改档后「过户」成会话表 */
  origin?: "created" | "imported";
  /** 被替换的原部件路径（xl/pivotTables/pivotTableN.xml）：保存时摘旧接新按它把旧部件从 raw 里摘掉 */
  partPath?: string;
  /** 原部件的 <pivotTableStyleInfo>（带回写，已裁决策 §11-5） */
  styleTag?: PivotTableStyleInfo;
  /** 原部件的 pivotTableDefinition@dataCaption（带回写，同 §11-5 原则） */
  dataCaption?: string;
  /** 整区指纹（PV2-4，仅导入改档 def）：改档可能只动四区而表头区与原表相同（如 F3 去一个行字段），
   *  撤销后表头指纹无法识别，保存预检按整区比对判「静态区被撤销」。
   *  PV2-5 起会话表带生效中的页字段选中项时也带整区指纹（改选只动数据区、表头可能不变，
   *  撤销后只有整区比对能识别；attach 与摘旧预检同查）。 */
  area?: PivotHeaderCellSnapshot[];
  /** 锚点已为页字段行抬升过（PV2-5）：带页字段的会话表锚点从缺省 A1 下移两行（A3）时置真；
   *  面板改档「加上页字段」只对未抬升过的锚点迁移，避免删了再加反复下移漂移。 */
  anchorLifted?: boolean;
  /** 经字段面板改档过（Y3，验收 2026-12-17）：一律带整区指纹——分组增删、差异档换基准项等改档
   *  表头不变，撤销后表头指纹照样对得上，只有整区比对能识别「静态区被撤销」；与 PV2-4 对导入
   *  改档表（origin="imported"）的处理同口径，attach 与摘旧预检同查。 */
  respeced?: boolean;
  /**
   * ④ 画布原生操作的几何（2026-12-18）：上次渲染的行结构（标签/层级/行种）、表头行数与
   * 列标签——选中工具条据此把选中的格映射成「行字段 k / 列字段」并给排序/筛选入口。
   * 随每次创建/刷新/改档更新；旧会话恢复的 def 没有它时工具条不给排序/筛选入口。
   */
  layout?: {
    headerRows: number;
    rows: number;
    cols: number;
    body: { label: string; level: number; kind: "leaf" | "subtotal" | "grandTotal" }[];
    /** 数据列的列标签（下标 = 数据列号；render 第 c 列（≥1）对应 colLabels[c-1]） */
    colLabels: string[][];
  };
  /**
   * 残留修复（2026-12-18 主人反馈问题2）：上次静态区写入的**完整包围盒**——锚点 + 行列数 +
   * 页字段条带行数。重排/重算前先按它整片清干净再写新布局（新布局更小/更大/连续改 N 次
   * 都无残留）；随每次创建/刷新/改档更新，旧会话恢复的老 def 没有它时退回 rows×cols@host。
   */
  written?: { anchor: string; rows: number; cols: number; topStrip?: number };
}

const defsByUnit = new Map<string, PivotSessionDef[]>();

function cloneJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export function registerPivotDef(unitId: string, def: PivotSessionDef): void {
  if (!unitId) return;
  const list = [...(defsByUnit.get(unitId) ?? [])];
  const copy = cloneJson(def);
  const i = list.findIndex((d) => d?.spec?.name === copy.spec.name);
  if (i >= 0) list[i] = copy;
  else list.push(copy);
  defsByUnit.set(unitId, list);
}

export function getPivotDefs(unitId: string): PivotSessionDef[] {
  return (defsByUnit.get(unitId) ?? []).map(cloneJson);
}

/** 供 getSnapshot 注入快照的 __pivotDefs（可 JSON 序列化） */
export function getPivotDefsForSnapshot(unitId: string): PivotSessionDef[] {
  return getPivotDefs(unitId);
}

/**
 * 清掉会话记录。names 给定时只清这些透视表名（保存开始时快照里带的那批），
 * 否则清空该工作簿全部会话记录。
 */
export function clearPivotDefs(unitId: string, names?: string[]): void {
  if (!unitId) return;
  if (!names) {
    defsByUnit.delete(unitId);
    return;
  }
  const drop = new Set(names);
  const rest = (defsByUnit.get(unitId) ?? []).filter((d) => !drop.has(d?.spec?.name ?? ""));
  if (rest.length) defsByUnit.set(unitId, rest);
  else defsByUnit.delete(unitId);
}

/** 测试辅助：清空整个注册表 */
export function resetPivotDefsForTests(): void {
  defsByUnit.clear();
  saveOutputs.clear();
  importedRefreshSizes.clear();
}

/* =====================================================================
 * 2. 保存输出回执（convert.ts → App.tsx，保存成功后收尾）
 * ===================================================================== */

export interface PivotSaveOutputInfo {
  unitId: string;
  /** 从最终输出文件重新提取的 __pivotRaw（没有任何透视表时为 null） */
  raw: PivotRaw | null;
  /** 最终输出文件里检测到的透视表数量 / 宿主表 */
  count: number;
  sheets: string[];
  extras?: string[];
  /** PV2-4（蓝本 §3.2 R17）：保存时被丢弃的定义（含原因）——App 侧透出「定义未写入」提示，不再静默 */
  droppedDefs?: { name: string; reason: string; origin?: "created" | "imported" }[];
}

const saveOutputs = new Map<string, PivotSaveOutputInfo>();

export function setPivotSaveOutput(info: PivotSaveOutputInfo): void {
  saveOutputs.set(info.unitId, info);
}

export function consumePivotSaveOutput(unitId: string): PivotSaveOutputInfo | null {
  const v = saveOutputs.get(unitId) ?? null;
  saveOutputs.delete(unitId);
  return v;
}

/* =====================================================================
 * 3. 快照侧纯函数（源网格抽取 / 表头校验 / 保存时写出）
 * ===================================================================== */

interface SnapshotSheetLike {
  id?: string;
  name?: string;
  cellData?: Record<string, Record<string, any>>;
}

function snapshotSheets(snapshot: any): SnapshotSheetLike[] {
  const arr = Array.isArray(snapshot?.sheets) ? snapshot.sheets : Object.values(snapshot?.sheets ?? {});
  return (arr as any[]).filter((s) => s && typeof s === "object");
}

function findSnapshotSheet(snapshot: any, name: string, id?: string): SnapshotSheetLike | null {
  const sheets = snapshotSheets(snapshot);
  if (id) {
    const byId = sheets.find((s) => String(s.id ?? "") === id);
    if (byId) return byId;
  }
  return sheets.find((s) => String(s.name ?? "") === name) ?? null;
}

function sheetCellData(sheet: SnapshotSheetLike, r: number, c: number): any {
  const rows = sheet.cellData as any;
  if (!rows) return undefined;
  const row = rows[String(r)] ?? rows[r];
  if (!row) return undefined;
  return row[String(c)] ?? row[c];
}

function snapshotCellValue(cell: any): PivotCellValue {
  if (!cell || typeof cell !== "object") return null;
  let v = cell.v;
  if (v === null || v === undefined || v === "") return null;
  if (cell.e === 1) return pivotError(String(v));
  if (typeof v === "object") {
    if (isPivotErrorCell(v)) return v;
    if ("v" in v) v = (v as any).v;
    else return String(v);
  }
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") return v;
  return String(v);
}

/** 从快照的源表 cellData 按 spec.source.ref 抽源网格（首行表头）；源表不存在或引用非法返回 null。 */
export function pivotGridFromSnapshot(snapshot: any, source: { sheet: string; ref: string }): PivotGrid | null {
  if (!source || typeof source.sheet !== "string" || typeof source.ref !== "string") return null;
  const sheet = findSnapshotSheet(snapshot, source.sheet);
  if (!sheet) return null;
  let range;
  try {
    range = parseRangeRef(source.ref);
  } catch {
    return null;
  }
  const height = range.end.row - range.start.row + 1;
  const width = range.end.col - range.start.col + 1;
  const grid: PivotGrid = [];
  for (let r = 0; r < height; r++) {
    const row: PivotCellValue[] = [];
    for (let c = 0; c < width; c++) {
      const cell = sheetCellData(sheet, range.start.row - 1 + r, range.start.col - 1 + c);
      row.push(snapshotCellValue(cell));
    }
    grid.push(row);
  }
  return grid;
}

function normalizeHeaderValue(v: unknown): PivotRenderValue {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "object") {
    const inner = (v as any).v;
    if (inner !== undefined) return normalizeHeaderValue(inner);
    return String(v);
  }
  return String(v);
}

function headerValuesEqual(a: PivotCellValue, b: PivotRenderValue): boolean {
  const av = normalizeHeaderValue(a);
  const bv = normalizeHeaderValue(b);
  if (av === bv) return true;
  if (typeof av === "number" && typeof bv === "number") return av === bv;
  return false;
}

/** 指纹比对公共体：host 表还在，且给定相对坐标的每个格子仍与签名一致（header 或 PV2-4 的整区 area）。 */
function pivotCellsMatchSnapshot(snapshot: any, def: PivotSessionDef, cells: PivotHeaderCellSnapshot[]): boolean {
  const spec = def?.spec;
  if (!spec) return false;
  const sheet = findSnapshotSheet(snapshot, spec.host?.sheet ?? "", def.hostSheetId);
  if (!sheet) return false;
  let anchor;
  try {
    anchor = parseCellRef(spec.host.cell);
  } catch {
    return false;
  }
  if (!cells.length) return false;
  for (const hc of cells) {
    const r = anchor.row - 1 + Number(hc.r);
    const c = anchor.col - 1 + Number(hc.c);
    const actual = snapshotCellValue(sheetCellData(sheet, r, c));
    if (!headerValuesEqual(actual, hc.v)) return false;
  }
  return true;
}

/** 快照样式里的数字格式（cellData 的 s → snapshot.styles 条目的 n.pattern / numberFormat.pattern） */
function snapshotCellNumFmt(snapshot: any, cell: any): string | undefined {
  const s = cell?.s;
  if (s === undefined || s === null || s === "") return undefined;
  const styles = snapshot?.styles;
  if (!styles) return undefined;
  const st = typeof s === "number" ? styles[s] ?? (styles as any[])[s] : styles[String(s)];
  if (!st || typeof st !== "object") return undefined;
  return st.n?.pattern ?? st.numberFormat?.pattern ?? undefined;
}

/**
 * 列格式的月/日读序（补修③，终验 §12.6-5「带列口径」）：格式裸串里第一个日期部件字母——
 * d 在先 = dm（d/m/yyyy 的 5/1/2026 是 1 月 5 日），m 在先 = md，y 在先 / 认不出 = undefined
 * （年在前本身无歧义，解析不依赖口径）。
 */
function dateOrderOfPattern(fmt: unknown): PivotDateOrder | undefined {
  if (fmt === null || fmt === undefined) return undefined;
  const bare = String(fmt)
    .replace(/\[[^\]]*\]/g, "")
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "");
  const ch = bare.match(/[ymd]/i)?.[0]?.toLowerCase();
  if (ch === "d") return "dm";
  if (ch === "m") return "md";
  return undefined;
}

/**
 * 补修②（方案乙）：快照源网格的日期列判定——与 readPivotSourceGridTyped 同一规则
 * （≥80% 非空数值格带日期格式），格式读自快照 styles；分组日期字段的列并进去（原 PV2-8c 语义）。
 * 保存链路据此把日期列换 ISO，并让写出器写 <d> 共享项 + cacheField numFmtId=14。
 * 补修③：同时回传每列的月/日读序——写出器把选中/基准标签按列口径解析（d/m/yyyy 列不取镜像日期）。
 */
function snapshotDateCols(
  snapshot: any,
  sheet: SnapshotSheetLike,
  grid: PivotGrid,
  spec: PivotSpec,
): { cols: number[]; orders: Record<number, PivotDateOrder> } {
  const header = grid[0] ?? [];
  const out = new Set<number>(
    (spec.grouping ?? [])
      .filter((g) => g.kind === "date")
      .map((g) => header.indexOf(g.field))
      .filter((i) => i >= 0),
  );
  const orders: Record<number, PivotDateOrder> = {};
  // 已由分组覆盖的列不再重复扫；其余列按格式判（每列扫最多 40 个数据格，与 typed 读源同阈值）
  let range: { start: { row: number; col: number }; end: { row: number; col: number } };
  try {
    range = parseRangeRef(sourceRefOf(spec));
  } catch {
    return { cols: [...out], orders };
  }
  const scanRows = Math.min(grid.length - 1, 40);
  const cellAt = (r: number, c: number): any => sheetCellData(sheet, range.start.row - 1 + r, range.start.col - 1 + c);
  for (let c = 0; c < header.length; c++) {
    const grouped = out.has(c);
    let fmtHits = 0;
    let nonEmpty = 0;
    let order: PivotDateOrder | undefined;
    for (let r = 1; r <= scanRows; r++) {
      const cell = cellAt(r, c);
      const v = cell?.v;
      if (v === null || v === undefined || v === "") continue;
      nonEmpty++;
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      const fmt = snapshotCellNumFmt(snapshot, cell);
      if (looksLikeDateFormat(fmt)) {
        fmtHits++;
        order ??= dateOrderOfPattern(fmt);
      }
    }
    if (nonEmpty > 0 && fmtHits / nonEmpty >= 0.8) {
      if (!grouped) out.add(c);
      if (order) orders[c] = order;
    }
  }
  return { cols: [...out], orders };
}

/** spec.source.ref 的安全读取（snapshotDateCols 内部解析用） */
function sourceRefOf(spec: PivotSpec): string {
  return typeof spec.source?.ref === "string" ? spec.source.ref : "";
}

/** PV2-8c：快照通道的日期列换 ISO（保存链路的网格来自快照原始值——Univer 日期格是序列数；
 *  分组 compute 只认 ISO 日期）。补修②起日期列判定扩到「格式像日期的列」并回传列号，
 *  写出器对这些列写 <d> 共享项 + numFmtId=14（方案乙）；只动日期列，其余格零变化。
 *  补修③：数值格转 ISO 时间戳——带小数的序列数保留时刻（按日截断会把同一天的两个时刻
 *  并成一个共享项，静态区行数对不上 location，终验 Z3），并回传各列月/日读序。 */
function typedSnapshotGrid(snapshot: any, spec: PivotSpec): { grid: PivotGrid; dateCols: number[]; dateOrders: Record<number, PivotDateOrder> } | null {
  const sheet = findSnapshotSheet(snapshot, spec.source?.sheet ?? "");
  const grid = pivotGridFromSnapshot(snapshot, spec.source);
  if (!grid) return null;
  const { cols: dateCols, orders: dateOrders } = snapshotDateCols(snapshot, sheet ?? {}, grid, spec);
  if (!dateCols.length) return { grid, dateCols, dateOrders };
  for (let r = 1; r < grid.length; r++) {
    const row = grid[r];
    for (const c of dateCols) {
      const v = row[c];
      if (typeof v === "number" && Number.isFinite(v)) {
        row[c] = excelSerialToIsoStamp(v) ?? v;
      }
    }
  }
  return { grid, dateCols, dateOrders };
}

/**
 * 撤销联动校验：宿主表还在，且左上角到表头最后一行的每个格子仍与创建/刷新时的渲染一致。
 * 不一致（例如用户撤销了静态值写入）返回 false，调用方应静默丢弃该定义。
 */
export function hostMatchesPivotHeader(snapshot: any, def: PivotSessionDef): boolean {
  const header = Array.isArray(def?.header) ? def.header : [];
  return pivotCellsMatchSnapshot(snapshot, def, header);
}

export interface AttachCreatedPivotsOptions {
  /** 调试/测试回调：某条定义被丢弃时的原因（静默丢弃 = 不抛错，可选观察） */
  onDrop?: (def: PivotSessionDef, reason: string) => void;
}

/**
 * 保存末尾：把 snapshot.__pivotDefs 里本次会话创建的透视表逐张写进工作簿 zip。
 * 顺序：先校验（宿主表存在 + 表头一致）→ 从快照源表抽网格 → attachPivotPackage（PB-1 写出 + 六处接线）
 *       → 整包 checkPivotPackage 自检；自检不过则丢弃全部新建透视表，返回原 buffer（保留静态值）。
 */
export async function attachCreatedPivots(
  snapshot: any,
  buffer: ArrayBuffer,
  options: AttachCreatedPivotsOptions = {},
): Promise<ArrayBuffer> {
  const rawDefs = Array.isArray(snapshot?.__pivotDefs) ? (snapshot.__pivotDefs as PivotSessionDef[]) : [];
  if (!rawDefs.length) return buffer;
  const onDrop = options.onDrop;
  let zip: JSZip | null = null;
  let attached = 0;
  for (const def of rawDefs) {
    const spec = def?.spec;
    if (!spec || !Array.isArray(spec.values) || !Array.isArray(spec.rows) || !Array.isArray(spec.cols)) {
      onDrop?.(def, "invalid-def");
      continue;
    }
    if (!hostMatchesPivotHeader(snapshot, def)) {
      onDrop?.(def, "host-header-mismatch");
      continue;
    }
    // PV2-4/PV2-5：def 带整区指纹时补一道整区比对——导入改档表与带页字段选中项的会话表
    // 都可能「只动数据区、表头不变」，撤销后只有整区比对能识别（静态区被撤销 → 定义不写入）
    if (Array.isArray(def.area) && def.area.length && !pivotCellsMatchSnapshot(snapshot, def, def.area)) {
      onDrop?.(def, "area-mismatch");
      continue;
    }
    const hostSheet = findSnapshotSheet(snapshot, spec.host?.sheet ?? "", def.hostSheetId);
    if (!hostSheet?.name) {
      onDrop?.(def, "host-sheet-missing");
      continue;
    }
    const sourceSheet = findSnapshotSheet(snapshot, spec.source?.sheet ?? "");
    if (!sourceSheet) {
      onDrop?.(def, "source-sheet-missing");
      continue;
    }
    const typedGrid = typedSnapshotGrid(snapshot, spec);
    if (!typedGrid) {
      onDrop?.(def, "source-grid-unavailable");
      continue;
    }
    const specForAttach: PivotSpec = { ...spec, host: { ...spec.host, sheet: String(hostSheet.name) } };
    try {
      // 按实际组合数（而非 sharedItems 笛卡尔积估算）给出与静态区一致的 location ref
      // 补修⑤（终验 §16.3 Z7）：重算带上 typed 网格的列口径——d/m 无证据列做页字段时，
      // 显示文本选中项按缺省 m/d 读会一行都对不上，location 比静态区少一行（WPS 打开弹替换确认框）
      const { render } = renderPivotFromGrid(
        specForAttach,
        typedGrid.grid,
        { ...(Object.keys(typedGrid.dateOrders).length ? { dateOrders: typedGrid.dateOrders } : {}) },
      );
      const locRef = rangeRefFromSize(parseCellRef(specForAttach.host.cell), render.cols, render.rows);
      zip ??= await JSZip.loadAsync(buffer);
      // PV2-4 带回写（蓝本 §2.3 已裁决策 §11-5）：导入表改档的 def 带上原部件的样式与 dataCaption，
      // 写出器原样透传——用户在 Excel 里换的样式、改的「值」标题不被重排冲掉；会话表走缺省。
      await attachPivotPackage(zip, specForAttach, typedGrid.grid, {
        locationRef: locRef,
        // PV2-5：写出器按界面语言的空白文案匹配「(空白)」选中项的 m 共享项
        blankLabel: tIn(getLang(), "pivot.blankLabel"),
        // 补修②（方案乙）：日期列标注——共享项写 <d> 规范 ISO + numFmtId=14；
      // 补修③：选中/基准标签按列口径解析（d/m/yyyy 列不取镜像日期）
        dateCols: typedGrid.dateCols,
        ...(Object.keys(typedGrid.dateOrders).length ? { dateOrders: typedGrid.dateOrders } : {}),
        ...(def.dataCaption ? { dataCaption: def.dataCaption } : {}),
        ...(def.styleTag ? { styleInfo: def.styleTag } : {}),
      });
      attached++;
    } catch (e: any) {
      onDrop?.(def, `attach-failed:${e?.message ?? String(e)}`);
    }
  }
  if (!zip || !attached) return buffer;
  const errors = await checkPivotPackage(zip);
  if (errors.length) {
    onDrop?.(rawDefs[0], `self-check-failed:${errors.join("; ")}`);
    return buffer;
  }
  return (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
}

/* ---------- PV2-4：摘旧接新（蓝本 §2.2 / §3.4） ---------- */

export interface ReplacedImportedTable {
  name: string;
  partPath: string;
}

export interface DropReplacedImportedResult {
  /** 摘过旧表的新 raw（不可变；没有改档表时原引用原样返回） */
  raw: PivotRaw | null;
  /** 被摘掉的旧表（保存时由 attachCreatedPivots 按新 spec 接新部件） */
  replaced: ReplacedImportedTable[];
  /** 预检不过的 def（不摘旧表；调用方从注册表移除并透出原因，文件里保留原表） */
  failed: { name: string; reason: string; origin?: "created" | "imported" }[];
}

/**
 * 摘旧接新第一步（PV2-4，蓝本 §2.2「两条写回路径」/ §3.4 锚点表）：
 * 把导入表改档的 def（origin="imported" 且带 partPath）指向的旧部件从 raw 里摘掉。
 *  - 不可变：返回新对象，入参 raw / 它的 parts 不被修改——保存失败或走回退分支时内存 raw 保持原样；
 *  - 只摘表部件（本体 + rels + sheet rels 关系 + Override + tables 元数据），缓存不动：
 *    没人引用的缓存由 A 的回注按既有级联剔除，共享缓存的其余表原封不动（终审 R3 的场景 2）；
 *  - 预检（表在 / 表头指纹 / 源在 / 网格抽得出 / 能渲染，与 attachCreatedPivots 同一条校验链）
 *    不过的 def：不摘旧表、进 failed——文件里保留原表，改档记录作废（终审 §2.2 兜底行）。
 */
export function dropReplacedImportedTables(
  snapshot: any,
  raw: PivotRaw | null | undefined,
  defs: PivotSessionDef[],
): DropReplacedImportedResult {
  const failed: DropReplacedImportedResult["failed"] = [];
  const replaced: ReplacedImportedTable[] = [];
  if (!raw?.parts || !Object.keys(raw.parts).length) return { raw: raw ?? null, replaced, failed };
  const importedDefs = defs.filter((d) => d?.origin === "imported" && d.partPath);
  if (!importedDefs.length) return { raw, replaced, failed };
  for (const def of importedDefs) {
    const spec = def.spec;
    const name = spec?.name ?? def.partPath ?? "";
    if (!spec || !Array.isArray(spec.values) || !Array.isArray(spec.rows) || !Array.isArray(spec.cols)) {
      failed.push({ name, reason: "invalid-def", origin: def.origin });
      continue;
    }
    const hostSheet = findSnapshotSheet(snapshot, spec.host?.sheet ?? "", def.hostSheetId);
    if (!hostSheet?.name) {
      failed.push({ name, reason: "host-sheet-missing", origin: def.origin });
      continue;
    }
    if (!hostMatchesPivotHeader(snapshot, def)) {
      failed.push({ name, reason: "host-header-mismatch", origin: def.origin });
      continue;
    }
    // PV2-4：改档可能只动四区而表头区与原表相同（如 F3 去一个行字段）——撤销后表头指纹一致，
    // 必须按整区指纹补一道，才能判「静态区被撤销」并保留原表
    if (Array.isArray(def.area) && def.area.length && !pivotCellsMatchSnapshot(snapshot, def, def.area)) {
      failed.push({ name, reason: "area-mismatch", origin: def.origin });
      continue;
    }
    if (!findSnapshotSheet(snapshot, spec.source?.sheet ?? "")) {
      failed.push({ name, reason: "source-sheet-missing", origin: def.origin });
      continue;
    }
    const typedGrid = typedSnapshotGrid(snapshot, spec);
    if (!typedGrid) {
      failed.push({ name, reason: "source-grid-unavailable", origin: def.origin });
      continue;
    }
    try {
      // 补修⑤（终验 §16.3 Z7）：预检重算与 attachCreatedPivots 同口径带列口径
      renderPivotFromGrid(
        { ...spec, host: { ...spec.host, sheet: String(hostSheet.name) } },
        typedGrid.grid,
        { ...(Object.keys(typedGrid.dateOrders).length ? { dateOrders: typedGrid.dateOrders } : {}) },
      );
    } catch (e: any) {
      failed.push({ name, reason: `render-failed:${e?.message ?? String(e)}`, origin: def.origin });
      continue;
    }
    replaced.push({ name, partPath: String(def.partPath) });
  }
  if (!replaced.length) return { raw, replaced, failed };

  const dropPaths = new Set(replaced.map((r) => r.partPath.replace(/^\//, "").toLowerCase()));
  /** 关系 target 归一到包内绝对路径（小写）：绝对（/xl/… 或 xl/…）、裸名、相对（../pivotTables/…，宿主表 rels 基目录 xl/worksheets） */
  const relTargetPath = (target: string): string => {
    const t = target.replace(/^\//, "");
    if (/^xl\//i.test(t)) return t.toLowerCase();
    const base = t.includes("/") ? "xl/worksheets" : "xl/pivotTables";
    const out: string[] = [];
    for (const seg of `${base}/${t}`.split("/")) {
      if (seg === "..") out.pop();
      else if (seg !== "." && seg !== "") out.push(seg);
    }
    return out.join("/").toLowerCase();
  };
  // parts：表部件本体 + 它的 rels（同 patchPivotRaw 的路径归一）
  const parts: Record<string, string> = {};
  for (const [p, b64] of Object.entries(raw.parts)) {
    const lp = p.replace(/^\//, "").toLowerCase();
    const base = lp.replace(/^xl\/pivottables\/_rels\//, "xl/pivottables/").replace(/\.rels$/, "");
    if (dropPaths.has(base)) continue;
    parts[p] = b64;
  }
  // relations：sheet rels 里的 pivotTable 关系（target 形态见 relTargetPath）
  const relations = raw.relations.filter((r) => !dropPaths.has(relTargetPath(r.target)));
  // contentTypes：Override 标签按 PartName 摘
  const contentTypes = raw.contentTypes.filter((tag) => {
    const part = (tag.match(/PartName="([^"]+)"/)?.[1] ?? "").replace(/^\//, "").toLowerCase();
    return !dropPaths.has(part);
  });
  // tables 元数据（缓存相关字段一律不动：共享缓存安全 + 未引用级联由 A 侧完成）
  const tables = raw.tables?.filter((t) => !dropPaths.has(t.path.replace(/^\//, "").toLowerCase()));
  return {
    raw: { ...raw, parts, relations, contentTypes, ...(tables !== undefined ? { tables } : {}) },
    replaced,
    failed,
  };
}

/* =====================================================================
 * 4. 渲染结果 → Univer 工作表（创建 / 刷新共用）
 * ===================================================================== */

/** 渲染样式 → Univer 单元格样式（pd.l 承担缩进） */
export function pivotStyleToUniver(style?: PivotRenderStyle): Record<string, any> | undefined {
  if (!style) return undefined;
  const s: Record<string, any> = {};
  if (style.bold) s.bl = 1;
  if (style.bg) s.bg = { rgb: style.bg };
  if (style.indent && style.indent > 0) s.pd = { l: style.indent };
  if (style.numFmt) s.n = { pattern: style.numFmt };
  return Object.keys(s).length ? s : undefined;
}

function cellValueTypeFlag(v: PivotRenderValue): number | undefined {
  if (typeof v === "string") return 1; // CellValueType.STRING：不解析公式 / 文本数字
  if (typeof v === "number") return 2; // NUMBER
  if (typeof v === "boolean") return 3; // BOOLEAN
  return undefined;
}

/**
 * 把渲染结果写进工作表（Univer 值写入接口，单次 setValues 写入值 + 完整样式，保证文本标签不被当公式/数字解析）。
 * 调用方负责开始撤销分组（beginSheetpiUndoGroup）；清旧区域、写新区域、列宽都在同一批命令里。
 * options.colNumFmts（PV2-2，蓝本 R18）：按列回填数据区的数字格式（下标 = 渲染列号）——
 * 纯刷新时结构没变，清旧区前记下的旧格式按列还原，避免把 12,345.00 这类格写成常规。
 * options.pageCells（PV2-5）：页字段行（render.pageCells，r=-2 相对结果区）——给了才写 ref 上方的
 *   页字段行与空行（写空白会把旧行文本一并清掉）；导入表纯刷新不传（页字段行原样保留，§2.1 第 11 条）。
 * options.clearTopRows（PV2-5）：清旧区时向上多清的行数——旧表带页字段行时传 2，把 ref 上方两行
 *   一并覆盖（蓝本 §7.5「清旧区把页字段行一并覆盖」）。
 */
/** 深宽表防线（2026-12-18 wide50 应力测试发现）：新表默认 1000×20，而 10 值字段 × 多列项的
 * 布局渲染跨度轻松超过 20 列——getRange 越界时 FRange 构造器直接 throw，建表/改档/刷新/导入重算
 * 四条写链同炸（装机版复现：建了空「数据透视表」页签 + toast 报错）。
 * 写入前统一保证容量：按本次写入的完整跨度扩表（走 sheet.command.set-worksheet-*-count，
 * 可撤销且落在当前撤销批次里）；命令不可用时退回直接改模型（不进撤销，纯兜底）。 */
function ensurePivotSheetCapacity(target: any, needCols: number, needRows: number): void {
  try {
    const curCols = Number(target?.getMaxColumns?.() ?? target?._worksheet?.getMaxColumns?.() ?? 0);
    const curRows = Number(target?.getMaxRows?.() ?? target?._worksheet?.getMaxRows?.() ?? 0);
    if (needCols <= curCols && needRows <= curRows) return;
    const unitId = String(target?._workbook?.getId?.() ?? target?.getUnitId?.() ?? "");
    const subUnitId = String(target?.getSheetId?.() ?? "");
    const svc = target?._commandService ?? target?._worksheet?._commandService ?? null;
    const tryGrow = (cmdId: string, params: Record<string, unknown>, direct: () => void): void => {
      try {
        if (svc?.syncExecuteCommand?.(cmdId, params)) return;
      } catch { /* 命令不可用走兜底 */ }
      try { direct(); } catch { /* 兜底也失败就按原逻辑继续 */ }
    };
    if (needCols > curCols && curCols > 0) {
      tryGrow("sheet.command.set-worksheet-column-count", { unitId, subUnitId, columnCount: needCols },
        () => (target._worksheet ?? target).setColumnCount(needCols));
    }
    if (needRows > curRows && curRows > 0) {
      tryGrow("sheet.command.set-worksheet-row-count", { unitId, subUnitId, rowCount: needRows },
        () => (target._worksheet ?? target).setRowCount(needRows));
    }
  } catch { /* 容量保证失败按原逻辑继续 */ }
}

export function writePivotRenderToSheet(
  target: any,
  row0: number,
  col0: number,
  render: PivotRenderResult,
  options: { clearRows?: number; clearCols?: number; clearTopRows?: number; colNumFmts?: (string | undefined)[] | null; pageCells?: PivotRenderCell[]; extraClearBoxes?: { r0: number; c0: number; rows: number; cols: number }[] } = {},
): void {
  // 容量护栏（见 ensurePivotSheetCapacity）：本次写入的完整跨度 = 主矩阵 ∪ 页字段条带 ∪ 清场盒
  const pageMaxC = options.pageCells?.length ? Math.max(...options.pageCells.map((c) => c.c)) + 1 : 0;
  const spanCols = Math.max(
    col0 + render.cols,
    col0 + pageMaxC,
    col0 + (options.clearCols ?? 0),
    ...(options.extraClearBoxes ?? []).map((b) => b.c0 + b.cols),
  );
  const spanRows = Math.max(
    row0 + render.rows,
    row0 + (options.clearRows ?? 0) + (options.clearTopRows ?? 0),
    ...(options.extraClearBoxes ?? []).map((b) => b.r0 + b.rows),
  );
  ensurePivotSheetCapacity(target, spanCols + 2, spanRows + 4);
  const clearTop = options.clearTopRows ?? 0;
  if (options.clearRows && options.clearCols) {
    const clearMatrix = Array.from({ length: options.clearRows + clearTop }, () => Array<any>(options.clearCols).fill(null));
    target.getRange(row0 - clearTop, col0, options.clearRows + clearTop, options.clearCols).setValues(clearMatrix);
  }
  // 残留修复（2026-12-18 问题2）：调用方给的旧透视包围盒清单——锚点可能因页字段迁移错位，
  // 逐盒清空（写 null 连样式引用一并摘掉），新布局更小/更大/锚点移动都不留残迹。
  for (const box of options.extraClearBoxes ?? []) {
    if (!box.rows || !box.cols || box.rows <= 0 || box.cols <= 0) continue;
    const clearMatrix = Array.from({ length: box.rows }, () => Array<any>(box.cols).fill(null));
    target.getRange(box.r0, box.c0, box.rows, box.cols).setValues(clearMatrix);
  }
  const matrix: any[][] = Array.from({ length: render.rows }, () => Array<any>(render.cols).fill(null));
  for (const cell of render.cells) {
    let s = pivotStyleToUniver(cell.style);
    // 数据区按列回填数字格式（渲染本身不继承源列格式；只回填有值的格，空白格保持空白）。
    // PV2-6：渲染自带 numFmt 的格（值显示方式百分比档 0.00%）优先——百分比列不能被旧的
    // 源列格式（如 #,##0）盖掉，否则刷新后显示 0.1234 而不是 12.34%（蓝本 R11 同源问题）
    // 主人反馈（2026-12-20 图3）：画布对「无数字格式的数值格」会画出完整浮点尾巴
    // （140210.409999999997）——写入时把源列无格式的数值格收敛到 10 位小数（显示等价 Excel
    // General：140210.41 / 0.3 / 1234，无尾点无千分位变化；精度损失仅浮点噪声级，刷新重算
    // 本来就从源数据重新生成）。有源格式（colNumFmts）或值显示方式格式的格不动。
    let cellValue = cell.v;
    if (typeof cellValue === "number" && cell.r >= render.headerRows && !cell.style?.numFmt
      && !options.colNumFmts?.[cell.c]) {
      cellValue = Number(cellValue.toFixed(10));
    }
    const colFmt = cell.v !== null && cell.r >= render.headerRows && !cell.style?.numFmt ? options.colNumFmts?.[cell.c] : undefined;
    if (colFmt) s = pivotStyleToUniver({ ...(cell.style ?? {}), numFmt: colFmt });
    if (cell.v === null && !s) {
      matrix[cell.r][cell.c] = null;
      continue;
    }
    const data: Record<string, any> = { v: cellValue };
    const t = cellValueTypeFlag(cellValue);
    if (t !== undefined) data.t = t;
    if (s) data.s = s;
    matrix[cell.r][cell.c] = data;
  }
  target.getRange(row0, col0, render.rows, render.cols).setValues(matrix);
  // 页字段行（PV2-5）：页字段行 + 空行两行横排写进 ref 上方（空白格清掉旧文本）
  const pageCells = options.pageCells;
  if (pageCells && pageCells.length) {
    const minR = Math.min(...pageCells.map((c) => c.r));
    const maxC = Math.max(...pageCells.map((c) => c.c));
    const strip: any[][] = Array.from({ length: 0 - minR }, () => Array<any>(maxC + 1).fill(null));
    for (const pc of pageCells) {
      if (pc.v === null || pc.v === undefined) continue;
      // ⑥（2026-12-18）：页字段格带表头底色（渲染侧 render.pageCells 已带 style），
      // 保存时随单元格样式进 xlsx，Excel/WPS 打开同款观感
      const pcStyle = pivotStyleToUniver(pc.style);
      strip[pc.r - minR][pc.c] = { v: pc.v, t: 1, ...(pcStyle ? { s: pcStyle } : {}) };
    }
    target.getRange(row0 + minR, col0, strip.length, maxC + 1).setValues(strip);
  }
  for (let c = 0; c < render.cols; c++) {
    try {
      target.setColumnWidth?.(col0 + c, render.colWidths[c]);
    } catch { /* 列宽失败不影响值 */ }
  }
}

function tfIn(lang: Lang, key: Parameters<typeof tIn>[1], args: Record<string, string | number>): string {
  return tIn(lang, key).replace(/\{(\w+)\}/g, (m, name: string) => (name in args ? String(args[name]) : m));
}

function cloneSpec(spec: PivotSpec): PivotSpec {
  return cloneJson(spec);
}

function uniquePivotSheetName(wb: any, base: string, lang: Lang, useDefaultN: boolean): string {
  const exists = (n: string) => !!wb?.getSheetByName?.(n);
  const trimmed = base.slice(0, 31);
  if (!exists(trimmed)) return trimmed;
  for (let n = 1; n < 10000; n++) {
    const name = useDefaultN ? tfIn(lang, "pivot.sheetNameN", { n }) : `${trimmed.slice(0, 28)}_${n}`;
    if (!exists(name)) return name;
  }
  throw new Error(tIn(lang, "pivot.err.sheetCreateFailed"));
}

/** 疑似日期样显示文本（与读源 cellOf 的换显示判定同一形状）。
 *  ①（2026-12-18）收紧：首段限「4 位年」或「1–2 位月/日」，尾段全串锚定（$）——
 *  千分位 "57,027.00"、小数 "100.00"、百分比 "85.0%" 这类数字显示文本不再被当成
 *  m.d 形状换显示文本（它们本就是数字格，原始值是数字，不该被日期形状误抢）。
 *  wide50 防线（2026-12-18 二次收紧）：月限 1–12、日限 1–31（"0.9" 不再像「0月9日」），
 *  d.m.y 欧式全式单独给分支；裸 "14.3"（无年）歧义过大不再命中。 */
const PIVOT_DATE_LIKE_RX = /^\s*(?:\d{4}\s*[-/.年]\s*(?:0?[1-9]|1[0-2])(?:\s*[-/.月]\s*(?:0?[1-9]|[12]\d|3[01]))?|(?:0?[1-9]|1[0-2])\s*[-/.]\s*(?:0?[1-9]|[12]\d|3[01])(?:\s*[-/.]\s*\d{4})?|(?:[12]\d|3[01])\s*[-/.]\s*(?:0?[1-9]|1[0-2])\s*[-/.]\s*\d{4}|(?:0?[1-9]|1[0-2])\s*月\s*(?:0?[1-9]|[12]\d|3[01]))(?:\s*日|\s*月)?\s*$/;

/** 显示文本是不是同一个数的另一种写法（截断尾数/千分位/百分号剥掉后数值相同）——
 *  是则绝不按日期换显示文本（wide50 防线：0.8999999999999999 显示成 "0.9"，
 *  旧判定把 "0.9" 当「0月9日」把数值格换成文本串，聚合整列少加）。 */
function numericDisplayMatches(disp: string, base: number): boolean {
  const parsed = normalizeNumericText(disp);
  if (!parsed) return false;
  const n = Number(parsed.value);
  if (!Number.isFinite(n)) return false;
  return Math.abs(n - base) <= Math.max(1e-9, Math.abs(base) * 1e-9);
}

/**
 * 读源列的月/日读序探测（补修④，终验 §14.6-1）：只看「有格子长得像日期」的列——
 * 逐格读数字格式（每列最多扫 40 个非空格，与 typed 读源 / snapshotDateCols 同阈值），
 * 第一个日期格式的格按 dateOrderOfPattern 定口径（d 在先 dm / m 在先 md / y 在先无歧义不标）。
 * 非日期列不进结果（Y2 无格式序列数保底、Z2 非日期列不日期化的形状门继续兜底）。
 */
function probeColumnDateOrders(
  sheet: any,
  range: { start: { row: number; col: number } },
  height: number,
  width: number,
  matrices: SourceMatrices,
): Record<number, PivotDateOrder> {
  const out: Record<number, PivotDateOrder> = {};
  const scanRows = Math.min(height - 1, 40);
  for (let c = 0; c < width; c++) {
    let datey = false;
    for (let r = 1; r <= scanRows && !datey; r++) {
      const v = rawCellValueAt(matrices, r, c);
      if (v === null || v === undefined || v === "") continue;
      const disp = matrices.display?.[r]?.[c];
      if (typeof v === "number") {
        datey = !!disp && disp !== String(v) && !numericDisplayMatches(disp, v) && PIVOT_DATE_LIKE_RX.test(disp);
      } else if (typeof v === "string") {
        datey = PIVOT_DATE_LIKE_RX.test(v);
      }
    }
    if (!datey) continue;
    for (let r = 1; r <= scanRows; r++) {
      const v = rawCellValueAt(matrices, r, c);
      if (v === null || v === undefined || v === "") continue;
      let fmt: unknown;
      try {
        fmt = sheet.getRange?.(range.start.row - 1 + r, range.start.col - 1 + c, 1, 1)?.getNumberFormat?.();
      } catch { break; }
      if (looksLikeDateFormat(fmt)) {
        const order = dateOrderOfPattern(fmt);
        if (order) out[c] = order;
        break;
      }
    }
  }
  return out;
}

/**
 * 从当前工作表按 source 区域读源网格（首行表头）。日期样式的数字会转成显示文本（按标签用）。
 * 补修④（终验 §14.6-1）：同时按列回报月/日读序（dateOrders）——应用内刷新 / 改档把口径
 * 传给 compute 的页字段过滤 / 差异档基准 / 选中项清洗三处，d/m/yyyy 列读回的 ISO 选中项
 * 不再落到缺省 md 上（Z5）。读不到工作表 / 区域非法时抛带文案的错误。
 * ① 数值列误判修复（2026-12-18）：原始值走 getCellDatas（数字就是数字），不再拿 numfmt
 * 拦截器换出来的显示文本（"57,027.00"）当判型输入——「销售额」这类千分位列的值区求和恢复可用。
 */
export function readPivotSourceGrid(
  workbook: any,
  source: { sheet: string; ref: string },
  lang: Lang = getLang(),
): { grid: PivotGrid; dateOrders: Record<number, PivotDateOrder> } {
  const sheet = workbook?.getSheetByName?.(source.sheet);
  if (!sheet) throw new Error(tfIn(lang, "pivot.err.sourceSheetMissing", { sheet: source.sheet }));
  let range;
  try {
    range = parseRangeRef(source.ref);
  } catch {
    throw new Error(tfIn(lang, "pivot.err.sourceRangeInvalid", { ref: source.ref }));
  }
  const height = range.end.row - range.start.row + 1;
  const width = range.end.col - range.start.col + 1;
  const fr = sheet.getRange(range.start.row - 1, range.start.col - 1, height, width);
  const matrices = readSourceMatrices(fr);
  const grid: PivotGrid = [];
  for (let r = 0; r < height; r++) {
    const row: PivotCellValue[] = [];
    for (let c = 0; c < width; c++) {
      row.push(pivotCellOf(matrices, r, c, matrices.display?.[r]?.[c]));
    }
    grid.push(row);
  }
  const dateOrders = probeColumnDateOrders(sheet, range, height, width, matrices);
  return { grid, dateOrders };
}

/* ---------- 读源三块矩阵 + 原始格解析（① 数值列误判修复，2026-12-18） ---------- */

/** 读源的矩阵块：拿不到的按空矩阵处理（读取失败不能自己先炸） */
interface SourceMatrices {
  /**
   * 原始格矩阵（getCellDatas：数字就是数字）。① 修复的关键：FRange.getValues() 读的是
   * numfmt 拦截器替换过的**显示值**（"57,027.00"、"12%"、日期串），按它判型会把千分位/
   * 货币/百分比格式的数值列整列判成文本（值区只给计数）。cellRead.ts / charts.ts / sort.ts
   * 都是同一根因、同一套 getCellDatas 做法；拿不到（测试桩等）回退 getValues。
   */
  raws: any[][] | null;
  /** getValues 的值矩阵（本应用里多为显示文本；公式格缓存缺失时的兜底来源） */
  values: any[][];
  /** 显示文本矩阵（日期格换显示文本用） */
  display: string[][] | null;
}

function readSourceMatrices(fr: any): SourceMatrices {
  let raws: any[][] | null = null;
  try {
    const rd = fr.getCellDatas?.();
    if (Array.isArray(rd)) raws = rd;
  } catch { /* 读不到原始格就退 getValues */ }
  let values: any[][] = [];
  try {
    values = fr.getValues?.() ?? [];
  } catch {
    values = [];
  }
  let display: string[][] | null = null;
  try {
    const d = fr.getDisplayValues?.();
    if (Array.isArray(d)) display = d;
  } catch { /* 取不到显示文本时只用原始值 */ }
  return { raws, values, display };
}

/** (r,c) 的原始格：原始值矩阵优先（null 是「空格」的定义值），缺格才落 getValues */
function rawCellAt(matrices: SourceMatrices, r: number, c: number): any {
  const cell = matrices.raws?.[r]?.[c];
  return cell === undefined ? matrices.values?.[r]?.[c] : cell;
}

/** (r,c) 的原始**值**：getCellDatas 的格是对象（{v, t, s}），取 .v；getValues 兜底本来就是裸值 */
function rawCellValueAt(matrices: SourceMatrices, r: number, c: number): any {
  const cell = rawCellAt(matrices, r, c);
  if (cell === null || cell === undefined) return cell;
  if (typeof cell === "object" && !isPivotErrorCell(cell)) {
    if ("v" in cell) return (cell as any).v;
    return cell;
  }
  return cell;
}

/**
 * 源格 → 透视值（① 修复后的统一解析）：
 *  - 原始格优先：数字保持数字（判型不再被千分位显示文本噎住）；富文本取显示文本；
 *    错误值带错误码；公式格缓存缺失回退 getValues 的计算结果；
 *  - 日期显示契约不变：数字格的显示文本长得像日期时仍换显示文本（按标签用）；
 *  - raws 不可用（getValues 兜底）时，文本形状的金额（"57,027.00"/"¥1,234.5"/"85%"）
 *    按 normalizeNumericText 剥离千分位/货币/百分号再解析；raws 在手时字符串是真实
 *    文本（用户存成文本的），原样保留。
 */
function pivotCellOf(
  matrices: SourceMatrices,
  r: number,
  c: number,
  disp: string | undefined,
  opts: { toDateIfDateCol?: (serial: number) => unknown } = {},
): PivotCellValue {
  let base = rawCellAt(matrices, r, c);
  if (base === undefined) return null;
  if (base === null || base === "") return null;
  if (typeof base === "object") {
    if (isPivotErrorCell(base)) return base;
    if ("error" in base && typeof (base as any).error === "string") return pivotError((base as any).error);
    if ((base as any).p) {
      // 富文本格的正文在富文本对象里，v 不一定有：取显示文本
      return disp === undefined || disp === "" || disp === null ? null : disp;
    }
    if ("v" in base) {
      const inner = (base as any).v;
      if (inner === undefined || inner === null || inner === "") {
        // 公式格缓存值可能还没算出来（formula-write 之后立刻读）：回退 getValues 的值
        const fb = matrices.values?.[r]?.[c];
        if (fb === undefined || fb === null || fb === "") return null;
        if (typeof fb === "number") return Number.isFinite(fb) ? fb : null;
        if (typeof fb === "string") return parseNumericDisplayText(fb, matrices.raws === null);
        return typeof fb === "boolean" ? fb : String(fb);
      }
      base = inner;
    } else {
      return String(base);
    }
  }
  if (typeof base === "number") {
    if (!Number.isFinite(base)) return null;
    if (opts.toDateIfDateCol) return (opts.toDateIfDateCol(base) ?? null) as PivotCellValue;
    // wide50 防线：显示文本只是同一个数的另一种写法（如 0.8999999999999999 → "0.9"）时，
    // 绝不当日期换显示文本——那会把数值格变成文本串，值区聚合整列少加
    if (disp && disp !== String(base) && !numericDisplayMatches(disp, base) && PIVOT_DATE_LIKE_RX.test(disp)) return disp;
    return base;
  }
  if (typeof base === "boolean") return base;
  if (typeof base === "string") return parseNumericDisplayText(base, matrices.raws === null);
  return String(base);
}

/**
 * 文本 → 透视值（① 兜底）：格式化文本（千分位/货币/百分号/全角）剥出来解析成数；
 * 其余文本原样保留。onlyWhenNoRaws 为真时只在「没有原始值矩阵」（getValues 兜底路径）
 * 才解析——raws 在手时字符串是用户存成文本的，不偷偷转数。
 */
function parseNumericDisplayText(s: string, onlyWhenNoRaws: boolean): PivotCellValue {
  if (onlyWhenNoRaws) {
    const parsed = normalizeNumericText(s);
    if (parsed) return parsed.value;
  }
  return s;
}

/* ---------- PV2-8c：类型化源网格（日期列保留 ISO 日期，不走显示文本反解——蓝本 R13） ---------- */

/** 数字格式含 y/m/d 字面（剔除 [..]/".."/\x 转义后）→ 视为日期格式 */
function looksLikeDateFormat(fmt: unknown): boolean {
  if (fmt === null || fmt === undefined) return false;
  const s = String(fmt).trim();
  if (!s || /^general$/i.test(s)) return false;
  const bare = s.replace(/\[[^\]]*\]/g, "").replace(/"[^"]*"/g, "").replace(/\\./g, "");
  return /[ymd]/i.test(bare);
}

/** Excel 1900 日期系统的序列数 → ISO 日期（YYYY-MM-DD，截到日）；越界/非有限返回 null */
export function excelSerialToIsoDate(serial: number): string | null {
  if (!Number.isFinite(serial)) return null;
  const ms = Math.round(serial * 86400000);
  const day = Math.floor(ms / 86400000);
  const d = new Date(Date.UTC(1899, 11, 30) + day * 86400000);
  const y = d.getUTCFullYear();
  const pad = (n: number): string => String(n).padStart(2, "0");
  if (y < 1900 || y > 9999) return null;
  return `${y}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export interface TypedSourceGrid {
  /** 源网格：日期列的数值格已转成 ISO 日期字符串（分组 compute 的直接输入） */
  grid: PivotGrid;
  /** 日期列下标（0 起；≥80% 非空数值格带日期格式的列） */
  dateCols: number[];
  /** 日期列下标 → 月/日读序（补修④，终验 §14.6-1；由列格式定，y 在先 / 认不出不标） */
  dateOrders: Record<number, PivotDateOrder>;
}

/**
 * 类型化读源（PV2-8c）：与 readPivotSourceGrid 同一条读取链，但日期格式的格保留类型
 * ——先按列判日期列（数值格带日期格式，或非空格是 ISO 日期文本：Univer 的 getValues
 * 对日期格返回格式化字符串，两条路径都要认），再把该列的数值格转 ISO 日期。
 * 字段面板的「日期分组」入口与日期分组 spec 的重算都走这条通道；其余列行为与普通读源一致。
 */
export function readPivotSourceGridTyped(workbook: any, source: { sheet: string; ref: string }, lang: Lang = getLang()): TypedSourceGrid {
  const sheet = workbook?.getSheetByName?.(source.sheet);
  if (!sheet) throw new Error(tfIn(lang, "pivot.err.sourceSheetMissing", { sheet: source.sheet }));
  let range;
  try {
    range = parseRangeRef(source.ref);
  } catch {
    throw new Error(tfIn(lang, "pivot.err.sourceRangeInvalid", { ref: source.ref }));
  }
  const height = range.end.row - range.start.row + 1;
  const width = range.end.col - range.start.col + 1;
  const fr = sheet.getRange(range.start.row - 1, range.start.col - 1, height, width);
  const matrices = readSourceMatrices(fr);
  // 日期列判定：每列扫最多 40 个数据格——原始值是带日期格式的数字、或本身就是 ISO 日期文本都算命中
  // （① 起 raws 在手，日期格不再依赖「getValues 返回格式化字符串」的形状）
  const ISO_RX = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2})?$/;
  const dateCols: number[] = [];
  const dateOrders: Record<number, PivotDateOrder> = {};
  const scanRows = Math.min(height - 1, 40);
  for (let c = 0; c < width; c++) {
    let fmtHits = 0;
    let nonEmpty = 0;
    let order: PivotDateOrder | undefined;
    for (let r = 1; r <= scanRows; r++) {
      const v = rawCellValueAt(matrices, r, c);
      if (v === null || v === undefined || v === "") continue;
      nonEmpty++;
      if (typeof v === "string") {
        if (ISO_RX.test(v.trim())) fmtHits++;
        continue;
      }
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      try {
        const fmt = sheet.getRange?.(range.start.row - 1 + r, range.start.col - 1 + c, 1, 1)?.getNumberFormat?.();
        if (looksLikeDateFormat(fmt)) {
          fmtHits++;
          order ??= dateOrderOfPattern(fmt);
        }
      } catch { /* 读不到格式就当没有 */ }
    }
    if (nonEmpty > 0 && fmtHits / nonEmpty >= 0.8) {
      dateCols.push(c);
      if (order) dateOrders[c] = order;
    }
  }
  const dateColSet = new Set(dateCols);
  const grid: PivotGrid = [];
  for (let r = 0; r < height; r++) {
    const row: PivotCellValue[] = [];
    for (let c = 0; c < width; c++) {
      const isDateCol = dateColSet.has(c);
      row.push(pivotCellOf(matrices, r, c, matrices.display?.[r]?.[c], isDateCol ? { toDateIfDateCol: (serial) => excelSerialToIsoDate(serial) ?? serial } : undefined));
    }
    grid.push(row);
  }
  return { grid, dateCols, dateOrders };
}

/* =====================================================================
 * 5. 创建 API（PB-4 UI / PB-5 调用）
 * ===================================================================== */

/**
 * 带页字段的宿主锚点（PV2-5，蓝本 §7.5 / R14）：页字段行横排在 location.ref 之外（上方两行，
 * 第 2 行空）——带 filters 的表锚点从缺省 A1 下移两行到 A3，与 Excel 新建透视表的起点一致。
 * 纯函数，改档迁移（applyPivotRespec）与创建共用同一口径。
 */
export function shiftHostCellForPageFields(hostCell: string): string {
  const a = parseCellRef(hostCell);
  return cellRef(a.col, a.row + 2);
}

export interface CreatePivotOptions {
  lang?: Lang;
  /** 新工作表基础名；默认按语言取「数据透视表」/「Pivot Table」 */
  sheetBaseName?: string;
  /** 默认 true：创建后切到新表 */
  activate?: boolean;
  /** 默认 true：登记到会话记录（保存时写出真透视表） */
  register?: boolean;
  /** 指定工作簿（默认当前活动工作簿；测试/多文档用） */
  workbook?: any;
}

export interface CreatePivotResult {
  sheetName: string;
  sheetId: string;
  /** 实际写入的 spec（host.sheet 已替换成新表名，host.cell 缺省 A1） */
  spec: PivotSpec;
  computed: PivotComputeResult;
  render: PivotRenderResult;
  def: PivotSessionDef;
  unitId: string;
}

/**
 * 残留修复（2026-12-18 主人反馈问题2）：重排/重算前要清掉的旧透视包围盒清单。
 * def.written（上次写入的完整范围，含页字段条带）优先——它精确记录上次写了多大一片；
 * 老会话恢复的 def 没有它时退回 rows×cols@host.cell + 页字段条带两行。两个来源都给
 * （页字段迁移后锚点错位，只清一处会留另一处的残迹），重复盒由调用方逐盒清空天然幂等。
 */
function pivotClearBoxesOf(def: PivotSessionDef): { r0: number; c0: number; rows: number; cols: number }[] {
  const boxes: { r0: number; c0: number; rows: number; cols: number }[] = [];
  const hadStrip = (def.spec.filters?.length ?? 0) > 0;
  try {
    const anchor = parseCellRef(def.spec.host.cell);
    if (def.rows && def.cols) {
      boxes.push({ r0: anchor.row - 1 - (hadStrip ? 2 : 0), c0: anchor.col - 1, rows: def.rows + (hadStrip ? 2 : 0), cols: def.cols });
    }
  } catch { /* 非法锚点跳过（written 盒还在下面兜） */ }
  const w = def.written;
  if (w) {
    try {
      const wa = parseCellRef(w.anchor);
      boxes.push({ r0: wa.row - 1 - (w.topStrip ?? 0), c0: wa.col - 1, rows: w.rows + (w.topStrip ?? 0), cols: w.cols });
    } catch { /* 非法锚点跳过 */ }
  }
  return boxes;
}

/** 渲染结果 → 会话 def 的 layout 几何（④ 画布原生操作用；随每次渲染更新） */
function pivotLayoutOf(render: PivotRenderResult, computed: PivotComputeResult): NonNullable<PivotSessionDef["layout"]> {
  return {
    headerRows: render.headerRows,
    rows: render.rows,
    cols: render.cols,
    body: render.body.map((b) => ({ label: b.label, level: b.level, kind: b.kind })),
    colLabels: computed.columns.map((c) => c.colLabels),
  };
}

/**
 * 创建透视表：给定 PivotSpec 与源数据网格，在活动工作簿新建工作表（数据透视表 / 数据透视表_N），
 * 写入静态结果（值与样式同一撤销批次），并登记会话记录。
 * 说明：
 *  - spec.host.sheet 会被忽略并替换为新表名；spec.host.cell 保留（缺省 A1）；
 *  - rawGrid 首行表头，行列必须与 spec.source.ref 一致；日期列请由调用方转成显示文本；
 *  - 本 API 不负责标记文档 dirty / toast，由调用方（PB-4 / PB-5）在返回后处理。
 */
export async function createPivotTable(
  specInput: PivotSpec,
  rawGrid: PivotGrid,
  options: CreatePivotOptions = {},
): Promise<CreatePivotResult> {
  if (!specInput || typeof specInput !== "object") throw new Error("透视表描述不能为空");
  const lang = options.lang ?? getLang();
  const { getAPI } = await import("../univer");
  const { beginSheetpiUndoGroup } = await import("../appHelpers");
  const wb = options.workbook ?? (getAPI() as any).getActiveWorkbook?.();
  if (!wb) throw new Error(tIn(lang, "pivot.err.noWorkbook"));
  const useDefaultN = !options.sheetBaseName;
  const baseName = options.sheetBaseName ?? tIn(lang, "pivot.sheetName");
  const sheetName = uniquePivotSheetName(wb, baseName, lang, useDefaultN);
  const hostCell = typeof specInput.host?.cell === "string" && specInput.host.cell.trim() ? specInput.host.cell.trim() : "A1";
  if (typeof wb.getSheetByName === "function" && typeof specInput.source?.sheet === "string" && specInput.source.sheet) {
    if (!wb.getSheetByName(specInput.source.sheet)) {
      throw new Error(tfIn(lang, "pivot.err.sourceSheetMissing", { sheet: specInput.source.sheet }));
    }
  }
  const unitId = String(wb.getId?.() ?? "");
  // 本次会话已有同名透视表时自动加后缀，避免会话记录互相覆盖（返回的 spec.name 是实际名称）
  let pivotName = typeof specInput.name === "string" ? specInput.name : "";
  if (unitId && pivotName) {
    const used = new Set(getPivotDefs(unitId).map((d) => d.spec?.name ?? ""));
    if (used.has(pivotName)) {
      const base = pivotName;
      for (let i = 2; ; i++) {
        const cand = `${base}_${i}`;
        if (!used.has(cand)) {
          pivotName = cand;
          break;
        }
      }
    }
  }
  const spec: PivotSpec = {
    ...specInput,
    name: pivotName,
    filters: Array.isArray(specInput.filters) ? [...specInput.filters] : [],
    rows: Array.isArray(specInput.rows) ? [...specInput.rows] : [],
    cols: Array.isArray(specInput.cols) ? [...specInput.cols] : [],
    values: Array.isArray(specInput.values) ? specInput.values.map((v) => ({ ...v })) : [],
    ...(specInput.filterSelections ? { filterSelections: cloneJson(specInput.filterSelections) } : {}),
    host: { sheet: sheetName, cell: hostCell },
  };
  // PV2-5：带页字段的表锚点下移两行（页字段行 + 空行画在 ref 外），与 Excel 新建起点一致
  const hasPageFields = spec.filters.length > 0;
  if (hasPageFields) spec.host = { sheet: sheetName, cell: shiftHostCellForPageFields(hostCell) };
  // 先在内存里算完并校验（失败不建表）
  const { computed, render } = renderPivotFromGrid(spec, rawGrid, { lang });
  const anchor = parseCellRef(spec.host.cell);
  const token = beginSheetpiUndoGroup();
  let target: any;
  try {
    // wide50 防线（2026-12-18）：建表就按渲染跨度定容（默认 20 列装不下 10 值 × 多列项的布局，
    // 静态区写入会越界）；写链入口的 ensurePivotSheetCapacity 是第二道保险（覆盖改档变宽等场景）
    const birthCols = Math.max(20, anchor.col - 1 + render.cols + 8);
    try {
      target = wb.insertSheet?.(sheetName, { sheet: { columnCount: birthCols } });
    } catch { /* 老宿主不认 options 时退回无参调用 */ }
    if (!target) {
      // 写链入口的 ensurePivotSheetCapacity 仍会兜底扩容
      target = wb.insertSheet?.(sheetName);
    }
    if (!target) throw new Error(tIn(lang, "pivot.err.sheetCreateFailed"));
    writePivotRenderToSheet(target, anchor.row - 1, anchor.col - 1, render, {
      ...(hasPageFields && render.pageCells.length ? { pageCells: render.pageCells } : {}),
    });
    if (options.activate !== false) {
      try {
        wb.setActiveSheet?.(target);
      } catch { /* ignore */ }
    }
  } finally {
    try {
      token.dispose();
    } catch { /* ignore */ }
  }
  const sheetId = String(target.getSheetId?.() ?? "");
  const def: PivotSessionDef = {
    spec: cloneSpec(spec),
    header: pivotHeaderSignature(render),
    headerRows: render.headerRows,
    rows: render.rows,
    cols: render.cols,
    layout: pivotLayoutOf(render, computed),
    // 残留修复：记录本次写入的完整包围盒（含页字段条带），下次重排前整片清干净
    written: { anchor: spec.host.cell, rows: render.rows, cols: render.cols, topStrip: hasPageFields ? 2 : 0 },
    ...(hasPageFields ? { anchorLifted: true } : {}),
    // PV2-5：创建时带页字段选中项也留整区指纹（撤销识别与 attach 预检同口径）
    ...(pivotFilterSelectionActive(spec) ? { area: pivotAreaSignature(render) } : {}),
    ...(sheetId ? { hostSheetId: sheetId } : {}),
  };
  if (options.register !== false && unitId) registerPivotDef(unitId, def);
  return { sheetName, sheetId, spec, computed, render, def, unitId };
}

/* =====================================================================
 * 6. 应用内刷新（pivot-refresh 核心）
 * ===================================================================== */

/* ---------- ②/③/④ 共用写互斥（2026-12-18）：同一张宿主表的静态区一次只有一条写链 ----------
 * 动态刷新（②）、实时面板改档（③）、画布排序/筛选（④）都可能同时触发重算重写；
 * 两条链交叠时后写者会拿旧 spec 覆盖新布局。applyPivotRespec 自带 per-name busy 语义
 * （面板自己串行化），这里只给 refreshPivot 内置排队，面板侧用它把自己的 apply 也排进同一条链。 */
let pivotWriteChain: Promise<unknown> = Promise.resolve();
export function withPivotWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = pivotWriteChain.then(fn, fn);
  pivotWriteChain = next.catch(() => undefined);
  return next;
}

/**
 * Y2/M6（验收 2026-12-17）：重算前清洗页字段选中项——选中标签在源里已不存在（被改名 / 删除）时
 * 重置为「全部」。留着死标签的话，界面一直显示旧标签（下拉空、数据区只剩总计 0），
 * 保存时写出器在共享项里找不到它抛错 → 整个定义被丢弃（Y2 第三条腿）。
 * 多选保留仍存在的项，全部失效才整键移除；selections 有效时原 spec 原样返回（引用不变）。
 */
function sanitizeStalePageSelections(
  spec: PivotSpec,
  grid: PivotGrid,
  lang: Lang,
  dateOrders?: Record<number, PivotDateOrder>,
): PivotSpec {
  const sels = spec.filterSelections;
  if (!sels) return spec;
  const header = grid[0] ?? [];
  const next: Record<string, PivotFilterSelection> = {};
  let changed = false;
  // 补修②：日期列的选中标签按日期部件对认（读回的 ISO 选中项对得上显示文本/序列数标签，
  // 文件重开再刷新不再被当成「源里已不存在」而误清洗）；补修③：月/日在前的列按整列口径单解——
  // 选中 1/5/2026 后源里只剩 5/1/2026 的行时，镜像不再互认，按 J6 回 (全部)。
  // 补修④（终验 §14.6-1）：读源按列格式回报的口径优先，columnDateOrder 只作兜底（三处调用点之三）。
  const selAlive = (sel: string, labels: string[], colIdx: number): boolean => {
    const order = dateOrders?.[colIdx] ?? columnDateOrder(labels);
    return labels.some((l) => pivotLabelMatchesItem(l, sel, order));
  };
  for (const f of spec.filters) {
    const sel = sels[f];
    if (sel === undefined || sel === null) continue;
    const colIdx = header.indexOf(f);
    const labels = colIdx >= 0 ? pivotAxisLabels(grid, colIdx, { lang }) : [];
    if (Array.isArray(sel)) {
      const kept = sel.filter((s) => selAlive(s, labels, colIdx));
      if (kept.length === sel.length) {
        next[f] = sel;
        continue;
      }
      changed = true;
      if (kept.length) next[f] = kept;
    } else if (selAlive(sel, labels, colIdx)) {
      next[f] = sel;
    } else {
      changed = true;
    }
  }
  if (!changed) return spec;
  const rest = { ...spec };
  delete rest.filterSelections;
  return Object.keys(next).length ? { ...rest, filterSelections: next } : rest;
}

/** 纯函数：按新源网格重算并生成新的渲染结果与会话定义（PB-5 可单测）。
 *  补修④：dateOrders 是读源按列格式回报的月/日读序——选中清洗与 compute 的页字段 /
 *  差异档基准共用这套口径（终验 §14.6-1）。 */
export function computeRefreshedPivot(
  def: PivotSessionDef,
  grid: PivotGrid,
  options: { lang?: Lang; dateOrders?: Record<number, PivotDateOrder> } = {},
): { spec: PivotSpec; computed: PivotComputeResult; render: PivotRenderResult; def: PivotSessionDef } {
  const lang = options.lang ?? getLang();
  const spec = sanitizeStalePageSelections(cloneSpec(def.spec), grid, lang, options.dateOrders);
  const { computed, render } = renderPivotFromGrid(spec, grid, { lang, ...(options.dateOrders ? { dateOrders: options.dateOrders } : {}) });
  // PV2-5：带生效中的页字段选中项时也留整区指纹（改选只动数据区，撤销后表头指纹抓不到）。
  // Y3：经面板改档过的 def（respeced）一律保留整区指纹——改档可能只动数据区而表头不变。
  const keepArea = def.origin === "imported" || def.respeced === true || pivotFilterSelectionActive(spec);
  const updated: PivotSessionDef = {
    ...cloneJson(def),
    spec,
    header: pivotHeaderSignature(render),
    headerRows: render.headerRows,
    rows: render.rows,
    cols: render.cols,
    layout: pivotLayoutOf(render, computed),
    // 残留修复：写入包围盒随每次重算/改档更新（连续多次改布局逐次记账，不累积残迹）
    written: { anchor: spec.host.cell, rows: render.rows, cols: render.cols, topStrip: (spec.filters?.length ?? 0) > 0 ? 2 : 0 },
    // 选中项被清洗掉时（Y2/M6）不能残留旧整区指纹：静态区已是「全部」形态，旧指纹必然对不上
    ...(keepArea ? { area: pivotAreaSignature(render) } : { area: undefined }),
  };
  return { spec, computed, render, def: updated };
}

export type RefreshUnsupportedCode =
  | "unsupported-imported"
  | "not-found"
  | "source-missing"
  | "host-missing"
  | "error";

/* ---------- PV2-2：导入表应用内刷新的辅助 ---------- */

/** 导入表纯刷新不登记 def、不改写部件；上次刷新写入的尺寸记在内存里，供下一次清旧区取大（防止新表比旧 ref 大时留残迹） */
const importedRefreshSizes = new Map<string, { rows: number; cols: number }>();

function importedSizeKey(unitId: string, key: string): string {
  return `${unitId}\u0000${key}`;
}

function lastImportedRefreshSize(unitId: string, key: string): { rows: number; cols: number } | undefined {
  return importedRefreshSizes.get(importedSizeKey(unitId, key));
}

function rememberImportedRefreshSize(unitId: string, key: string, rows: number, cols: number): void {
  importedRefreshSizes.set(importedSizeKey(unitId, key), { rows, cols });
}

/** 测试辅助：清空导入表刷新尺寸记录 */
export function resetImportedRefreshSizesForTests(): void {
  importedRefreshSizes.clear();
}

/** 工作表解析：先按 id 跟随改名，再按名字（导入时记录的 id 在当前簿里还在就叫新名字，preserve.resolveSheet 同口径） */
function resolveWorkbookSheet(wb: any, name: string, id?: string): any {
  try {
    if (id) {
      const s = wb.getSheetBySheetId?.(String(id));
      if (s) return s;
    }
  } catch { /* ignore */ }
  try {
    return wb.getSheetByName?.(name) ?? null;
  } catch { return null; }
}

/** 源网格首行 → 表头文本（第 12 条表头对账用；错误值取错误码，空白为空串） */
function gridHeaderText(v: PivotCellValue): string {
  if (v === null || v === undefined || v === "") return "";
  if (isPivotErrorCell(v)) return v.error;
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return String(v);
}

/**
 * 清旧区前记下旧静态区数据列的数字格式（蓝本 R18）：每列从第一个数据行向下扫最多 40 格，
 * 取第一个非 General 的格式；列位与纯刷新后的渲染一一对应。
 */
function readDataColumnNumFmts(
  sheet: any,
  anchor: { row: number; col: number },
  span: { row1: number; col1: number; row2: number; col2: number } | null,
  firstDataRowRel: number,
): (string | undefined)[] | null {
  if (!span) return null;
  const spanRows = span.row2 - span.row1 + 1;
  const spanCols = span.col2 - span.col1 + 1;
  if (spanCols < 2 || spanRows <= firstDataRowRel) return null;
  const out: (string | undefined)[] = [undefined]; // 第 0 列是行标签列，不回填
  const scanRows = Math.min(spanRows - firstDataRowRel, 40);
  for (let c = 1; c < spanCols; c++) {
    let fmt: string | undefined;
    for (let r = firstDataRowRel; r < firstDataRowRel + scanRows; r++) {
      try {
        const raw = sheet.getRange?.(anchor.row - 1 + r, anchor.col - 1 + c, 1, 1)?.getNumberFormat?.();
        const text = raw === undefined || raw === null ? "" : String(raw).trim();
        if (text && !/^general$/i.test(text)) {
          fmt = text;
          break;
        }
      } catch { /* 读不到格式就当没有 */ }
    }
    out.push(fmt);
  }
  return out;
}

/** 转换失败 → unsupported 的统一形状（code 沿用 unsupported-imported，reason 是逐条原因文案） */
function importedUnsupported(name: string, lang: Lang, issues: ImportedSpecIssue[], fallback: string) {
  return {
    name,
    code: "unsupported-imported" as const,
    reason: importedSpecIssueTexts(issues, lang) || fallback,
  };
}


export interface RefreshUnsupportedInfo {
  name?: string;
  code: RefreshUnsupportedCode;
  reason: string;
}

export interface RefreshedPivotInfo {
  name: string;
  sheet: string;
  rows: number;
  cols: number;
}

export interface RefreshPivotResult {
  ok: boolean;
  refreshed: RefreshedPivotInfo[];
  unsupported: RefreshUnsupportedInfo[];
  reason?: string;
}

export interface RefreshPivotOptions {
  /** 透视表名；省略时刷新当前工作簿全部「本次会话创建」的透视表 */
  name?: string;
  /**
   * ② 动态刷新（2026-12-18）：按名单刷新——源表变更事件只重算「源落在被改表上」的那几张
   * （会话 def 名 + 导入表名都算）。与 name 互斥（name 优先）；名单外的导入表不再按
   * unsupported-imported 逐条上报（不是本次目标，刷不到不算错）。
   */
  names?: string[];
  lang?: Lang;
  unitId?: string;
  workbook?: any;
  /** 已知的导入透视表名（PB-5 从 snapshot.__pivotRaw / 只读列表传入）：指定 name 时返回明确的不支持原因 */
  importedNames?: string[];
  /** 或直接传 snapshot.__pivotRaw.tables（{ name }[]） */
  importedTables?: { name?: string }[];
  /** 导入透视表的原始部件（PV2-2）：给了才对导入表跑转换判定，可转换的按 spec 走 compute/render 应用内刷新 */
  importedRaw?: PivotRawLike | null;
  /** 读源网格的覆写（测试用）；默认从工作簿源表读。补修⑤（G-4）：可回 { grid, dateOrders }
   *  显式带上读源按列格式回报的月/日读序——接线钉要求这条注入口能传口径（裸网格仍视为不带）。 */
  readGrid?: (spec: PivotSpec) => PivotGrid | { grid: PivotGrid; dateOrders?: Record<number, PivotDateOrder> };
}

/**
 * 补修⑤（G-4）：readGrid 注入口返回值归一——裸网格视为不带口径，{ grid, dateOrders } 带口径。
 * 归一后的口径走与真实读源（readPivotSourceGrid）相同的递交链进 computeRefreshedPivot / render。
 */
function normalizeGridRead(
  read: PivotGrid | { grid: PivotGrid; dateOrders?: Record<number, PivotDateOrder> },
): { grid: PivotGrid; dateOrders: Record<number, PivotDateOrder> } {
  return Array.isArray(read)
    ? { grid: read, dateOrders: {} }
    : { grid: read.grid, dateOrders: read.dateOrders ?? {} };
}

/**
 * 应用内刷新：
 *  - 会话内创建的透视表：按 pivotStore 的 PivotSpec 从当前源数据重算，重写静态区（同一撤销批次；
 *    旧区域比新区域大时先清旧区域），更新会话定义的表头指纹；
 *  - 导入的透视表（PV2-2，蓝本 §7.2）：给了 importedRaw 时逐张跑转换判定（importedSpec 12 条）——
 *    可转换的按 spec 走 readPivotSourceGrid → renderPivotFromGrid → writePivotRenderToSheet 重算静态区
 *    （不改写 pivotTable XML，刷新语义与 Excel「刷新数据」一致：值变、字段布局不变）；不可转换的
 *    返回 unsupported-imported + 判定表逐条原因。纯刷新不登记 def、不动 __pivotRaw。
 */
export async function refreshPivot(options: RefreshPivotOptions = {}): Promise<RefreshPivotResult> {
  return withPivotWriteLock(() => refreshPivotInner(options));
}

async function refreshPivotInner(options: RefreshPivotOptions = {}): Promise<RefreshPivotResult> {
  const lang = options.lang ?? getLang();
  // 补修⑤（G-4）：注入 workbook 的调用方（测试桩）不拉 Univer 单例——univer / appHelpers
  // 带 CSS 静态导入，Node 套件加载不了；应用内不带 workbook，两条 import 照旧（撤销分组语义不变）。
  const getAPI = options.workbook ? null : (await import("../univer")).getAPI;
  const beginSheetpiUndoGroup = options.workbook
    ? (): { dispose: () => void } => ({ dispose: () => {} })
    : (await import("../appHelpers")).beginSheetpiUndoGroup;
  const wb = options.workbook ?? (getAPI as any)?.()?.getActiveWorkbook?.();
  if (!wb) throw new Error(tIn(lang, "pivot.err.noWorkbook"));
  const unitId = options.unitId ?? String(wb.getId?.() ?? "");
  const defs = getPivotDefs(unitId);
  const importedNames = new Set<string>();
  for (const n of options.importedNames ?? []) if (n) importedNames.add(String(n));
  for (const t of options.importedTables ?? []) if (t?.name) importedNames.add(String(t.name));
  // PV2-2：导入表结构（有 raw 才能转；没传 raw 时导入表维持既有 unsupported-imported 口径）
  const importedParsed: ParsedPivot[] = options.importedRaw ? parsePivotsFromRaw(options.importedRaw) : [];
  const sessionNames = new Set(defs.map((d) => d.spec?.name ?? ""));
  // ② 动态刷新：names 名单过滤（name 优先）；名单外的导入表不进目标、也不上报 unsupported
  const namesFilter = options.names ? new Set(options.names.filter((n): n is string => !!n)) : null;
  const importedTargets = importedParsed.filter((p) => p.name && !sessionNames.has(p.name) && (!options.name || p.name === options.name) && (!namesFilter || namesFilter.has(p.name)));

  const unsupported: RefreshUnsupportedInfo[] = [];
  const refreshed: RefreshedPivotInfo[] = [];
  const targets = options.name
    ? defs.filter((d) => d.spec?.name === options.name)
    : namesFilter
      ? defs.filter((d) => namesFilter.has(d.spec?.name ?? ""))
      : defs;

  if (options.name && !targets.length && !importedTargets.length) {
    if (importedNames.has(options.name)) {
      const reason = tIn(lang, "pivot.refresh.unsupportedImported");
      return { ok: false, refreshed: [], unsupported: [{ name: options.name, code: "unsupported-imported", reason }], reason };
    }
    const reason = tfIn(lang, "pivot.refresh.notFound", { name: options.name });
    return { ok: false, refreshed: [], unsupported: [{ name: options.name, code: "not-found", reason }], reason };
  }
  if (!options.name && !targets.length && !importedTargets.length && !importedNames.size) {
    const reason = tIn(lang, "pivot.refresh.noneCreated");
    return { ok: false, refreshed: [], unsupported: [], reason };
  }

  const token = beginSheetpiUndoGroup();
  try {
    for (const def of targets) {
      const name = def.spec?.name ?? "";
      let hostSheet: any = null;
      try {
        hostSheet = wb.getSheetByName?.(def.spec.host.sheet) ?? null;
        if (!hostSheet && def.hostSheetId) hostSheet = wb.getSheetBySheetId?.(def.hostSheetId) ?? null;
      } catch { /* ignore */ }
      if (!hostSheet) {
        unsupported.push({
          name,
          code: "host-missing",
          reason: tfIn(lang, "pivot.refresh.hostSheetMissing", { sheet: def.spec.host.sheet }),
        });
        continue;
      }
      let grid: PivotGrid;
      let dateOrders: Record<number, PivotDateOrder> = {};
      try {
        // PV2-8c：日期分组的 def 走类型化读源（日期列保留 ISO 日期），其余 def 原通道不变；
        // 补修④：两种读源都按列格式回报月/日读序，随 computeRefreshedPivot 进三处匹配点。
        // 补修⑤（G-4）：readGrid 注入口经 normalizeGridRead 归一后可显式带回读源口径
        const read = options.readGrid
          ? normalizeGridRead(options.readGrid(def.spec))
          : (def.spec.grouping?.some((g) => g.kind === "date")
            ? readPivotSourceGridTyped(wb, def.spec.source, lang)
            : readPivotSourceGrid(wb, def.spec.source, lang));
        grid = read.grid;
        dateOrders = read.dateOrders;
      } catch (e: any) {
        unsupported.push({
          name,
          code: "source-missing",
          reason: e?.message ?? tfIn(lang, "pivot.refresh.sourceSheetMissing", { sheet: def.spec.source.sheet }),
        });
        continue;
      }
      try {
        const next = computeRefreshedPivot(def, grid, { lang, ...(Object.keys(dateOrders).length ? { dateOrders } : {}) });
        const nextSpec = next.spec;
        const hostName = String(hostSheet.getSheetName?.() ?? nextSpec.host.sheet);
        nextSpec.host.sheet = hostName;
        next.def.spec.host.sheet = hostName;
        const anchor = parseCellRef(nextSpec.host.cell);
        // 残留修复（2026-12-18 问题2）：按上次写入的完整包围盒（written/rows×cols@host，含页字段
        // 条带）逐盒清空再写新布局——新布局更小/更大/锚点迁移都不留残迹
        writePivotRenderToSheet(hostSheet, anchor.row - 1, anchor.col - 1, next.render, {
          extraClearBoxes: pivotClearBoxesOf(def),
          ...(next.render.pageCells.length ? { pageCells: next.render.pageCells } : {}),
        });
        next.def.hostSheetId = String(hostSheet.getSheetId?.() ?? def.hostSheetId ?? "");
        if (unitId) registerPivotDef(unitId, next.def);
        refreshed.push({ name, sheet: hostName, rows: next.render.rows, cols: next.render.cols });
      } catch (e: any) {
        unsupported.push({ name, code: "error", reason: e?.message ?? String(e) });
      }
    }

    // ---- PV2-2：导入表分支（同一撤销批次；可转换的重算静态区，不可转换的逐条原因） ----
    for (const p of importedTargets) {
      const name = p.name;
      // 判定表 1-11 + 值字段个数 / ref 合法性（只读部件文本，先算便宜且原因最具体）。
      // 表存在性不走 ctx.sheetNames 的按名检查：改名要用 sheetIds 跟随，放在下面按 id 解析。
      const converted = convertImportedPivot(p, { lang });
      if (!converted.ok) {
        unsupported.push(importedUnsupported(name, lang, converted.issues, tIn(lang, "pivot.refresh.unsupportedImported")));
        continue;
      }
      // 宿主表：按 id 跟随改名，再按部件里的名字
      const hostSheet = resolveWorkbookSheet(wb, p.hostSheet, p.hostSheetId);
      if (!hostSheet) {
        unsupported.push({
          name,
          code: "host-missing",
          reason: tfIn(lang, "pivot.refresh.hostSheetMissing", { sheet: p.hostSheet }),
        });
        continue;
      }
      // 源表：workbook 当前表名（sheetIds 跟随改名；id 解析不到再按名，都没有则源不可用）
      const srcId = (options.importedRaw as { sheetIds?: Record<string, string> } | null | undefined)?.sheetIds?.[p.source.sheet];
      const srcSheet = resolveWorkbookSheet(wb, p.source.sheet, srcId);
      if (!srcSheet) {
        unsupported.push(importedUnsupported(name, lang, [
          { rule: 12, kind: "source-sheet-missing", field: p.source.sheet },
        ], tfIn(lang, "pivot.refresh.sourceSheetMissing", { sheet: p.source.sheet })));
        continue;
      }
      let grid: PivotGrid;
      let dateOrders: Record<number, PivotDateOrder> = {};
      try {
        // 补修④：导入分支同样按列格式回报口径——重载后 ISO 选中项的行匹配不再缺省猜 md
        const read = readPivotSourceGrid(wb, { sheet: String(srcSheet.getSheetName?.() ?? p.source.sheet), ref: p.source.ref }, lang);
        grid = read.grid;
        dateOrders = read.dateOrders;
      } catch (e: any) {
        unsupported.push({
          name,
          code: "source-missing",
          reason: e?.message ?? tfIn(lang, "pivot.refresh.sourceSheetMissing", { sheet: p.source.sheet }),
        });
        continue;
      }
      // 第 12 条余下的表头对账（需要源网格）：不满足则只读 + 原因
      const headerCtx = convertImportedPivot(p, {
        sourceHeader: (grid[0] ?? []).map((v) => gridHeaderText(v)),
        lang,
      });
      if (!headerCtx.ok) {
        unsupported.push(importedUnsupported(name, lang, headerCtx.issues, tIn(lang, "pivot.refresh.unsupportedImported")));
        continue;
      }
      const spec = headerCtx.spec;
      try {
        const hostName = String(hostSheet.getSheetName?.() ?? spec.host.sheet);
        spec.host.sheet = hostName;
        const { render } = renderPivotFromGrid(spec, grid, { lang, ...(Object.keys(dateOrders).length ? { dateOrders } : {}) });
        const anchor = parseCellRef(spec.host.cell);
        // 清旧区跨度：XML location ref（不改写部件，ref 停留在导入时）与上次应用内刷新写入的尺寸取大
        const span = p.locationRef ? parseA1Span(p.locationRef) : null;
        const sizeKey = p.partPath ?? `${p.hostSheet}!${p.host.cell}`;
        const last = lastImportedRefreshSize(unitId, sizeKey);
        const clearRows = Math.max(span ? span.row2 - span.row1 + 1 : 0, last?.rows ?? 0);
        const clearCols = Math.max(span ? span.col2 - span.col1 + 1 : 0, last?.cols ?? 0);
        // 数字格式保留（R18）：清旧区前记下数据区各列格式，写完按列回填
        const colNumFmts = readDataColumnNumFmts(hostSheet, anchor, span, Math.max(1, p.locationOffsets?.firstDataRow ?? 1));
        writePivotRenderToSheet(hostSheet, anchor.row - 1, anchor.col - 1, render, {
          ...(clearRows && clearCols ? { clearRows, clearCols } : {}),
          ...(colNumFmts ? { colNumFmts } : {}),
        });
        rememberImportedRefreshSize(unitId, sizeKey, render.rows, render.cols);
        refreshed.push({ name, sheet: hostName, rows: render.rows, cols: render.cols });
      } catch (e: any) {
        unsupported.push({ name, code: "error", reason: e?.message ?? String(e) });
      }
    }
  } finally {
    try {
      token.dispose();
    } catch { /* ignore */ }
  }

  // importedNames 里没有解析结果的（没传 raw / raw 解析不到该表）→ 维持既有口径。
  // Y6（验收 2026-12-17）：已过户成会话 def 的表（sessionNames）在会话分支里已刷新成功，
  // 不能再按「导入表不支持」多报一条；否则 res.ok 误为 false，AI 的回执也带上 unsupported。
  const handledNames = new Set(importedTargets.map((p) => p.name));
  if (!options.name) {
    for (const n of importedNames) {
      if (handledNames.has(n) || sessionNames.has(n)) continue;
      // ② 动态刷新：names 名单外的导入表不是本次目标，不按 unsupported 上报
      if (namesFilter && !namesFilter.has(n)) continue;
      unsupported.push({
        name: n,
        code: "unsupported-imported",
        reason: tIn(lang, "pivot.refresh.unsupportedImported"),
      });
    }
  }
  const ok = refreshed.length > 0 && unsupported.length === 0;
  return {
    ok,
    refreshed,
    unsupported,
    ...(ok ? {} : { reason: unsupported[0]?.reason ?? tIn(lang, "pivot.refresh.noneCreated") }),
  };
}

/** 别名：PB-5 的 pivot-refresh 任务执行器可直接调用 refreshPivot；保留此别名便于阅读 */
export const refreshPivotTable = refreshPivot;

/* =====================================================================
 * 7. 字段面板的改档应用（透视 v2 PV2-3，蓝本 §3.1）
 * ===================================================================== */

export type ApplyRespecCode =
  | "not-found"
  | "host-missing"
  | "source-missing"
  | "busy"
  | "error";

/** 导入表第一次改档的登记信息（PV2-4，蓝本 §2.2：改档那一刻这张表就「过户」成会话表） */
export interface ImportedOriginInfo {
  /** 原部件路径（xl/pivotTables/pivotTableN.xml）：保存时摘旧接新按它摘掉旧部件 */
  partPath: string;
  /** 原部件的 <pivotTableStyleInfo>（带回写，已裁决策 §11-5） */
  styleTag?: PivotTableStyleInfo;
  /** 原部件的 dataCaption（带回写，同 §11-5 原则） */
  dataCaption?: string;
  /** 宿主表 id（导入时记录；改名跟随用） */
  hostSheetId?: string;
  /** 原部件 location ref 的跨度（行/列）：清旧区的下限（应用内刷新写过的更大尺寸自动取大） */
  spanRows?: number;
  spanCols?: number;
  /** 原表（改档前）的等价 spec（Y1，验收 2026-12-17：convertImportedPivot 产物，host 已跟改名）。
   *  合成基座 def 的「旧」属性（页字段有无 / 锚点）从这里取——不能拿新 spec 冒充旧表：
   *  首次改档就加页字段时，旧 spec 无 filters 才能触发锚点迁移，拿 nextSpec 会误判「旧表已带页字段」，
   *  不迁移却按带页字段清顶两行 → 清区从第 -2 行起，报 Range is out of bounds。 */
  baseSpec?: PivotSpec;
}

export interface ApplyPivotRespecOptions {
  /** 要改档的透视表名（必须是本会话登记的会话表） */
  name: string;
  /** 改档后的完整 spec（applyCfgToSpec 的产物；source / host 沿用原表） */
  nextSpec: PivotSpec;
  unitId?: string;
  workbook?: any;
  lang?: Lang;
  /** 读源网格的覆写（测试用）；默认从工作簿源表读。补修⑤（G-4）：可回 { grid, dateOrders }
   *  显式带上读源按列格式回报的月/日读序（与 refreshPivot 的注入口同形状，normalizeGridRead 归一）。 */
  readGrid?: (spec: PivotSpec) => PivotGrid | { grid: PivotGrid; dateOrders?: Record<number, PivotDateOrder> };
  /** PV2-4：导入表第一次改档时带（def 还不存在，按它创建 origin="imported" 的会话 def） */
  importedOrigin?: ImportedOriginInfo;
}

export interface ApplyPivotRespecResult {
  ok: boolean;
  name: string;
  sheet?: string;
  rows?: number;
  cols?: number;
  code?: ApplyRespecCode;
  reason?: string;
}

/** 同一张表的改档应用互斥：连点「应用」时后到的直接拒绝（busy），不排队不等待。
 *  一次应用 = 一个撤销批次；排队会让一次点击变成两个批次，撤销语义就乱了。
 *  UI 侧按钮在应用期间置灰 + 成功后关面板，正常操作到不了这里。 */
const respecBusy = new Set<string>();

/**
 * 字段面板「应用」通道（会话表改档；导入表第一次改档带 importedOrigin，蓝本 §2.2 过户口径）：
 *  - 重读源网格 → compute/render 重算（复用 computeRefreshedPivot：换 spec、沿用 host）；
 *  - 一个撤销批次：清旧区（按原 def 的 rows/cols；导入表取 location 跨度与上次刷新尺寸的较大者）
 *    → 写新区 → 列宽；
 *  - 更新/登记会话 def（会话表换 spec；导入表按 importedOrigin 创建 origin="imported" 的 def）；
 *  - 不碰 XML / __pivotRaw：真透视表定义在保存时由 attachCreatedPivots 按新 spec 写出（蓝本 §3.1），
 *    被替换的旧部件由 dropReplacedImportedTables 在保存快照准备时摘掉（§2.2 摘旧接新）。
 */
export async function applyPivotRespec(options: ApplyPivotRespecOptions): Promise<ApplyPivotRespecResult> {
  const lang = options.lang ?? getLang();
  const name = options.name;
  // 补修⑤（G-4）：与 refreshPivot 同口径——注入 workbook 时不拉 Univer 单例（Node 套件可走）
  const getAPI = options.workbook ? null : (await import("../univer")).getAPI;
  const beginSheetpiUndoGroup = options.workbook
    ? (): { dispose: () => void } => ({ dispose: () => {} })
    : (await import("../appHelpers")).beginSheetpiUndoGroup;
  const wb = options.workbook ?? (getAPI as any)?.()?.getActiveWorkbook?.();
  if (!wb) throw new Error(tIn(lang, "pivot.err.noWorkbook"));
  const unitId = options.unitId ?? String(wb.getId?.() ?? "");
  // PV2-4：导入表第一次改档——def 还不存在，按 importedOrigin 合成基座 def（清旧区跨度=location 与上次刷新取大）
  // Y1：spec 用原表的等价 spec（baseSpec），不拿 nextSpec 冒充旧表——锚点迁移的「旧表带不带页字段」
  // 与「旧锚点」都必须读被改档那张表的真值，否则首次改档加页字段会按假旧值清出负行号区间。
  const importedOrigin = options.importedOrigin;
  let def: PivotSessionDef | undefined = getPivotDefs(unitId).find((d) => d.spec?.name === name);
  if (!def && importedOrigin) {
    const last = importedOrigin.partPath ? lastImportedRefreshSize(unitId, importedOrigin.partPath) : undefined;
    def = {
      spec: importedOrigin.baseSpec ? cloneSpec(importedOrigin.baseSpec) : options.nextSpec,
      header: [],
      headerRows: 1,
      rows: Math.max(importedOrigin.spanRows ?? 0, last?.rows ?? 0),
      cols: Math.max(importedOrigin.spanCols ?? 0, last?.cols ?? 0),
      ...(importedOrigin.hostSheetId ? { hostSheetId: importedOrigin.hostSheetId } : {}),
      origin: "imported",
      partPath: importedOrigin.partPath,
      ...(importedOrigin.styleTag ? { styleTag: importedOrigin.styleTag } : {}),
      ...(importedOrigin.dataCaption ? { dataCaption: importedOrigin.dataCaption } : {}),
    };
  }
  if (!def) {
    return { ok: false, name, code: "not-found", reason: tfIn(lang, "pivot.refresh.notFound", { name }) };
  }
  const busyKey = `${unitId}\n${name}`;
  if (respecBusy.has(busyKey)) {
    return { ok: false, name, code: "busy", reason: tIn(lang, "pivot.pv2.busy") };
  }
  respecBusy.add(busyKey);
  const token = beginSheetpiUndoGroup();
  try {
    let hostSheet: any = null;
    try {
      hostSheet = wb.getSheetByName?.(def.spec.host.sheet) ?? null;
      if (!hostSheet && def.hostSheetId) hostSheet = wb.getSheetBySheetId?.(def.hostSheetId) ?? null;
    } catch { /* ignore */ }
    if (!hostSheet) {
      return { ok: false, name, code: "host-missing", reason: tfIn(lang, "pivot.refresh.hostSheetMissing", { sheet: def.spec.host.sheet }) };
    }
    let grid: PivotGrid;
    let dateOrders: Record<number, PivotDateOrder> = {};
    try {
      // PV2-8c：日期分组 spec 走类型化读源（与面板预览同一条通道），其余原通道不变；
      // 补修④：两种读源都按列格式回报月/日读序，改档重算的三处匹配点用真口径。
      // 补修⑤（G-4）：readGrid 注入口经 normalizeGridRead 归一后可显式带回读源口径
      const read = options.readGrid
        ? normalizeGridRead(options.readGrid(options.nextSpec))
        : (options.nextSpec.grouping?.some((g) => g.kind === "date")
          ? readPivotSourceGridTyped(wb, options.nextSpec.source, lang)
          : readPivotSourceGrid(wb, options.nextSpec.source, lang));
      grid = read.grid;
      dateOrders = read.dateOrders;
    } catch (e: any) {
      return { ok: false, name, code: "source-missing", reason: e?.message ?? tfIn(lang, "pivot.refresh.sourceSheetMissing", { sheet: options.nextSpec.source.sheet }) };
    }
    // PV2-5 锚点迁移（蓝本 §7.5「改档加上页字段的同样迁移」）：原表没有页字段、新 spec 加了页字段，
    // 且锚点还没抬升过（anchorLifted，防删了再加反复下移漂移）→ 锚点下移两行，页字段行写在原锚点处。
    // 抬升前先看上方两行是否被别的数据占用——共享表上的导入表尤其可能撞内容，占用就拒绝本次应用。
    let nextSpec = options.nextSpec;
    const oldHadPageFields = (def.spec.filters?.length ?? 0) > 0;
    const newHasPageFields = (nextSpec.filters?.length ?? 0) > 0;
    const needsLift = newHasPageFields && !oldHadPageFields && !def.anchorLifted;
    if (needsLift) {
      const oldAnchor = parseCellRef(def.spec.host.cell);
      const width = Math.max(1, nextSpec.filters.length * 2);
      let occupied = false;
      try {
        const strip = hostSheet.getRange?.(oldAnchor.row - 1 - 2, oldAnchor.col - 1, 2, width)?.getValues?.() ?? [];
        occupied = strip.some((row: any[]) => (row ?? []).some((v) => v !== null && v !== undefined && v !== ""));
      } catch { /* 读不到（测试桩等）就不拦 */ }
      if (occupied) {
        return { ok: false, name, code: "error", reason: tIn(lang, "pivot.pv2.pageAreaOccupied") };
      }
      // Y7（验收 2026-12-17）：迁移前先按旧锚点清掉旧区域（def.rows × def.cols）。
      // 迁移后的清旧区从新锚点起算，页行条带又只盖页字段的两列——旧锚点下第 1–2 行、
      // 第 3 列以远的旧表头没人清，残留在新表上方并随保存写进文件。
      if ((def.rows ?? 0) > 0 && (def.cols ?? 0) > 0) {
        try {
          const nulls: any[][] = Array.from({ length: def.rows }, () => Array<any>(def.cols).fill(null));
          hostSheet.getRange(oldAnchor.row - 1, oldAnchor.col - 1, def.rows, def.cols).setValues(nulls);
        } catch { /* 清不掉（测试桩等）时交由主写路径的 clearRows 清下半部分 */ }
      }
      nextSpec = { ...nextSpec, host: { ...nextSpec.host, cell: shiftHostCellForPageFields(def.spec.host.cell) } };
    }
    // 重算重绘：换 spec 重算（computeRefreshedPivot 顺带产出新表头指纹与尺寸）
    const next = computeRefreshedPivot(
      { ...def, spec: nextSpec, ...(needsLift ? { anchorLifted: true } : {}) },
      grid,
      { lang, ...(Object.keys(dateOrders).length ? { dateOrders } : {}) },
    );
    // Y3：经面板改档的 def 一律带整区指纹（分组增删、差异档换基准项等改档表头不变，
    // 撤销后只有整区比对能识别「静态区被撤销」；与 PV2-4 对导入改档表的处理同口径）
    next.def.respeced = true;
    const hostName = String(hostSheet.getSheetName?.() ?? next.spec.host.sheet);
    next.spec.host.sheet = hostName;
    next.def.spec.host.sheet = hostName;
    const anchor = parseCellRef(next.spec.host.cell);
    // 残留修复（2026-12-18 问题2）：按上次写入的完整包围盒逐盒清空再写新布局（oldHadPageFields
    // 的页字段条带两行也在 pivotClearBoxesOf 的盒子里）；连续多次改布局逐次记账，不累积残迹
    writePivotRenderToSheet(hostSheet, anchor.row - 1, anchor.col - 1, next.render, {
      extraClearBoxes: pivotClearBoxesOf(def),
      ...(next.render.pageCells.length ? { pageCells: next.render.pageCells } : {}),
    });
    next.def.hostSheetId = String(hostSheet.getSheetId?.() ?? def.hostSheetId ?? "");
    if (unitId) registerPivotDef(unitId, next.def);
    return { ok: true, name, sheet: hostName, rows: next.render.rows, cols: next.render.cols };
  } catch (e: any) {
    return { ok: false, name, code: "error", reason: e?.message ?? String(e) };
  } finally {
    respecBusy.delete(busyKey);
    try {
      token.dispose();
    } catch { /* ignore */ }
  }
}
