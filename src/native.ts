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
export interface SparseSheet { name: string; rows: number; cols: number; }
export interface SparseOpen { path: string; pivots: number; sheets: SparseSheet[]; elapsed_ms: number; }
export interface SparseRange { start_row: number; start_col: number; rows: number; cols: number; values: (string | null)[][]; }

export const nativeOpen = (path: string) => invoke<NativeOpen>("native_open", { path });
export const sparseOpen = (path: string) => invoke<SparseOpen>("sparse_open", { path });
export const sparseRange = (path: string, sheet: string, startRow: number, startCol: number, rows: number, cols: number) =>
  invoke<SparseRange>("sparse_range", { path, sheet, startRow, startCol, rows, cols });

export interface SparseEdit { row: number; col: number; value: string | null; }
export interface NativeSummaryValue { field: number; agg: string; }
export interface NativeSummary { columns: string[]; rows: (string | null)[][]; elapsed_ms: number; }

export const nativeSummary = (path: string, sheet: string, rowFields: number[], values: NativeSummaryValue[]) =>
  invoke<NativeSummary>("native_summary", { path, sheet, rowFields, values });

export const sparseSave = (path: string, sheet: string, edits: SparseEdit[], output: string) =>
  invoke<void>("sparse_save", { path, sheet, edits, output });
export const nativePage = (path: string, sheet: string, offset: number, limit = 100) =>
  invoke<NativePage>("native_page", { path, sheet, offset, limit });

/** 本地 OpenAI 兼容服务的一次性对话请求：桌面版经原生命令代发（本地服务拒 CORS）。
 *  url 为完整 chat/completions 地址；body 是已序列化的 JSON 字符串；返回响应体原文。 */
export const localChat = (url: string, apiKey: string, body: string) =>
  invoke<string>("sheetpi_local_chat", { url, apiKey, body });

/** 关闭按钮最小化到系统托盘（Ask 2026-12-24）：把 uiPrefs.closeToTray 推给 Rust；仅桌面版可用，Web 端调用静默忽略 */
export async function setCloseToTray(enabled: boolean): Promise<void> {
  if (!nativeAvailable()) return;
  await invoke("sheetpi_set_close_to_tray", { enabled });
}

/** 客户端联网搜索（Ask 2026-12-24）：桌面版走原生命令绕 CORS；Web 端返回错误回执（模型改用已知知识） */
export interface WebSearchResult { title: string; url: string; snippet: string }
export async function nativeWebSearch(query: string): Promise<WebSearchResult[]> {
  if (!nativeAvailable()) throw new Error("联网搜索仅桌面版可用（Web 版没有这个通道）");
  return invoke<WebSearchResult[]>("sheetpi_web_search", { query });
}

/** 读网页正文（Ask 2026-12-24）：http/https + 内网黑名单 + HTML 转文本（≤30k 字符） */
export interface ReadUrlResult { text: string; truncated: boolean }
export async function nativeReadUrl(url: string): Promise<ReadUrlResult> {
  if (!nativeAvailable()) throw new Error("读网页仅桌面版可用（Web 版没有这个通道）");
  return invoke<ReadUrlResult>("sheetpi_read_url", { url });
}
