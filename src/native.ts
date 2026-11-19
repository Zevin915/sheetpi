/** Tauri 原生大数据桥（仅桌面端可用；Web 端调用会抛错）。 */
export interface NativeSheetInfo { name: string; rows: number; cols: number; }
export interface NativeInfo { path: string; sheets: NativeSheetInfo[]; elapsed_ms: number; }
export interface NativeQuery {
  columns: string[];
  rows: (string | null)[][];
  has_more: boolean;
  elapsed_ms: number;
  total_rows: number;
}

export function nativeAvailable(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!nativeAvailable()) throw new Error("原生大数据接口仅在桌面版可用");
  const core = await import("@tauri-apps/api/core");
  return core.invoke<T>(cmd, args);
}

export interface NativeOpen {
  info: NativeInfo;
  headers: (string | null)[];
  rows: (string | null)[][];
  has_more: boolean;
}
export interface NativePage { rows: (string | null)[][]; has_more: boolean; }

export const nativeXlsxInfo = (path: string) => invoke<NativeInfo>("native_xlsx_info", { path });
export const nativeXlsxQuery = (path: string, sheet: string, sql: string, page = 0, pageSize = 100) =>
  invoke<NativeQuery>("native_xlsx_query", { path, sheet, sql, page, pageSize });
export const nativeOpen = (path: string) => invoke<NativeOpen>("native_open", { path });
export const nativePage = (path: string, sheet: string, offset: number, limit = 100) =>
  invoke<NativePage>("native_page", { path, sheet, offset, limit });
