/**
 * SheetPi 命令层：UI 按钮与 AI 工具共用的操作入口。
 *
 * 为什么需要这一层：现有操作都是 App.tsx 里的 React 闭包，依赖当前选区、
 * 格式栏状态和弹窗状态。AI 若直接调 Univer API，会绕过工具栏同步、dirty
 * 标记和确认流程。命令层让 UI 和 AI 走同一个 executeCommand。
 *
 * 约定：
 * - 命令参数用“名称引用”（sheet 名、A1 区域、列名），不要求调用方算索引。
 * - 每个写命令声明 risk；destructive/irreversible 由上层强制确认。
 * - preview 只描述影响范围，不修改文档。
 * - 失败抛错，executeCommand 统一转成 { ok:false, message }。
 */
import { getMeta, resolveSheet, resolveColumn, parseA1, toA1, colLetter, type SheetMeta } from "./meta";
import { logCommand, type LogActor } from "./logger";
import { t, tf } from "./i18n";

export type CommandRisk = "read" | "write" | "destructive" | "irreversible";
export type CommandCategory = "file" | "sheet" | "range" | "format" | "data" | "summary" | "chart" | "app" | "meta";

export interface PreviewModel {
  sheetName?: string;
  ranges: string[];
  summary: string;
  affectedCells: number;
}

export interface CommandResult {
  ok: boolean;
  message?: string;
  data?: any;
}

export interface CommandCtx {
  getAPI: () => any;
  activeRange: () => any;
  markDirty: () => void;
  toast: (msg: string) => void;
}

export interface CommandParam {
  type: "string" | "number" | "boolean" | "array" | "object";
  description: string;
  required?: boolean;
  enum?: string[];
}

export interface SheetPiCommand {
  id: string;
  title: string;
  category: CommandCategory;
  risk: CommandRisk;
  params?: Record<string, CommandParam>;
  preview?: (p: any, ctx: CommandCtx) => PreviewModel | null;
  run: (p: any, ctx: CommandCtx) => Promise<CommandResult> | CommandResult;
}

export interface AuditEntry {
  at: number;
  id: string;
  params: string; // 截断后的 JSON
  ok: boolean;
  message?: string;
  ms: number;
}

const registry = new Map<string, SheetPiCommand>();
const audit: AuditEntry[] = [];
const AUDIT_LIMIT = 500;

export function registerCommand(cmd: SheetPiCommand): void {
  registry.set(cmd.id, cmd);
}

export function getCommand(id: string): SheetPiCommand | null {
  return registry.get(id) ?? null;
}

export function listCommands(): SheetPiCommand[] {
  return [...registry.values()];
}

/** 供 AI 手册/帮助中心生成命令清单 */
export function commandManifest(): Array<{ id: string; title: string; category: string; risk: string }> {
  return listCommands().map((c) => ({ id: c.id, title: c.title, category: c.category, risk: c.risk }));
}

export async function executeCommand(id: string, params: Record<string, any>, ctx: CommandCtx, actor: LogActor = "user"): Promise<CommandResult> {
  const cmd = registry.get(id);
  if (!cmd) return { ok: false, message: tf("commands.unknown", { id }) };
  const started = Date.now();
  try {
    const result = await cmd.run(params ?? {}, ctx);
    const ms = Date.now() - started;
    pushAudit({ at: started, id, params: shrink(params), ok: result.ok, message: result.message, ms });
    logCommand(id, params, actor, result.ok, ms, result.message);
    return result;
  } catch (e: any) {
    const message = e?.message ?? String(e);
    const ms = Date.now() - started;
    pushAudit({ at: started, id, params: shrink(params), ok: false, message, ms });
    logCommand(id, params, actor, false, ms, message);
    return { ok: false, message };
  }
}

export function getAudit(): AuditEntry[] {
  return audit.slice();
}

export function clearAudit(): void {
  audit.length = 0;
}

export function pushAudit(entry: AuditEntry): void {
  audit.push(entry);
  if (audit.length > AUDIT_LIMIT) audit.splice(0, audit.length - AUDIT_LIMIT);
}

/* ------------------------------ 目标解析 ------------------------------ */

export interface Target {
  sheet: any;
  sheetMeta: SheetMeta | null;
  bounds: { r1: number; c1: number; r2: number; c2: number };
}

/**
 * 解析操作目标：sheet 名（可省略=活动表）+ A1 区域（可省略=当前选区/数据区）。
 * 名称解析失败会抛出带候选信息的错误，避免静默改错位置。
 */
export function resolveTarget(p: { sheet?: string; range?: string; useSelection?: boolean; useDataRange?: boolean }, ctx: CommandCtx): Target {
  const api = ctx.getAPI() as any;
  const wb = api.getActiveWorkbook?.();
  if (!wb) throw new Error(t("commands.noWorkbook"));
  const meta = getMeta();

  let sheet: any;
  let sheetMeta: SheetMeta | null = null;
  if (p.sheet) {
    const hit = resolveSheet(meta, p.sheet);
    if (hit.value) {
      sheetMeta = hit.value;
      sheet = wb.getSheetByName?.(hit.value.name);
    }
    if (!sheet && hit.candidates.length) {
      throw new Error(tf("commands.sheetAmbiguous", { name: p.sheet, list: hit.candidates.map((c) => c.name).join(listSep()) }));
    }
    if (!sheet) throw new Error(tf("commands.sheetNotFound", { name: p.sheet, list: (meta?.sheets ?? []).map((s) => s.name).join(listSep()) }));
  } else {
    sheet = wb.getActiveSheet?.();
    sheetMeta = meta?.sheets.find((s) => s.id === String(sheet?.getSheetId?.() ?? "")) ?? null;
  }
  if (!sheet) throw new Error(t("commands.noActiveSheet"));

  let bounds: Target["bounds"] | null = null;
  if (p.range) {
    bounds = parseA1(p.range);
    if (!bounds) throw new Error(tf("commands.badRange", { range: p.range, example: "A1:H1" }));
  } else if (p.useSelection !== false) {
    const rng = ctx.activeRange();
    const ir = rng?.getRange?.();
    if (ir) bounds = { r1: ir.startRow, c1: ir.startColumn, r2: ir.endRow, c2: ir.endColumn };
  }
  if (!bounds && p.useDataRange) {
    const dr = sheet.getDataRange?.()?.getRange?.();
    if (dr) bounds = { r1: dr.startRow, c1: dr.startColumn, r2: dr.endRow, c2: dr.endColumn };
  }
  if (!bounds) throw new Error(tf("commands.noRange", { example: "A1:H1" }));
  return { sheet, sheetMeta, bounds };
}

/** 列表分隔符：中文「、」、英文「, 」 */
function listSep(): string {
  return t("common.listSeparator");
}

export function targetA1(t: Target): string {
  return toA1(t.bounds);
}

export function targetCells(t: Target): number {
  return (t.bounds.r2 - t.bounds.r1 + 1) * (t.bounds.c2 - t.bounds.c1 + 1);
}

/** 取 sheet 里的列名（用于审计/预览文案） */
export function targetFieldNames(t: Target, columns?: number[]): string[] {
  const cols = t.sheetMeta?.primary?.columns ?? [];
  return (columns ?? []).map((c) => {
    const meta = cols.find((x) => x.index === c);
    return meta?.name ?? colLetter(c);
  });
}

/** 解析列引用（名称/字母/序号）→ 0 基列号；多个候选时报错 */
export function resolveColumnIndex(sheet: SheetMeta | null, ref: string): number {
  const hit = resolveColumn(sheet, ref);
  if (hit.value) return hit.value.index;
  if (hit.candidates.length) throw new Error(tf("commands.fieldAmbiguous", { name: ref, list: hit.candidates.map((c) => c.name ?? c.letter).join(listSep()) }));
  const cols = sheet?.primary?.columns ?? [];
  throw new Error(tf("commands.fieldNotFound", { name: ref, list: cols.filter((c) => c.name).slice(0, 20).map((c) => c.name).join(listSep()) }));
}

function shrink(params: any): string {
  try {
    const text = JSON.stringify(params ?? {});
    if (!text) return "";
    if (text.length <= 400) return text;
    return text.slice(0, 400) + "…";
  } catch {
    return "";
  }
}
