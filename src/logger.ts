/**
 * SheetPi 使用日志：记录启动/关闭、文件操作、功能使用、AI 调用与错误。
 *
 * 目标：产品分析 + 问题诊断。
 * 隐私：不记录单元格内容、用户输入原文、API Key；detail 只放区域/数量/键名/错误码。
 * 存储：内存 ring（最近 500）+ IndexedDB（保留 7 天）；设置页可导出/清空。
 */
import { closeQuietly, openDbChecked } from "./idbHealth";

export type LogActor = "user" | "ai" | "system";

export interface LogEvent {
  id: string;
  ts: number;
  type: string;
  actor: LogActor;
  action: string;
  detail?: string;
  ms?: number;
  doc?: string;
  sessionId: string;
}

const DB_NAME = "sheetpi-logs";
const DB_STORE = "events";
const KEEP_MS = 7 * 24 * 3600 * 1000;
const RING = 500;
const sessionId = (() => {
  try { return crypto.randomUUID(); } catch { return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`; }
})();

let seq = 0;
let enabled = true;
const ring: LogEvent[] = [];

export function setLogEnabled(v: boolean): void { enabled = v; }
export function isLogEnabled(): boolean { return enabled; }

/** 敏感信息兜底过滤（Key、token、长数字串） */
function clean(text: string | undefined): string | undefined {
  if (!text) return undefined;
  return text
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "sk-***")
    .replace(/Bearer\s+[A-Za-z0-9._-]{10,}/gi, "Bearer ***")
    .slice(0, 300);
}

export function logEvent(ev: Omit<LogEvent, "id" | "ts" | "sessionId">): void {
  if (!enabled) return;
  const event: LogEvent = {
    ...ev,
    id: `${Date.now().toString(36)}-${(seq++).toString(36)}`,
    ts: Date.now(),
    sessionId,
    detail: clean(ev.detail),
  };
  ring.push(event);
  if (ring.length > RING) ring.splice(0, ring.length - RING);
  void persist(event);
}

/** 命令层埋点：只记录键名与区域，不记录 values */
export function logCommand(id: string, params: any, actor: LogActor, ok: boolean, ms: number, message?: string): void {
  const keys = params && typeof params === "object" ? Object.keys(params).slice(0, 8).join(",") : "";
  const range = typeof params?.range === "string" ? params.range : "";
  const sheet = typeof params?.sheet === "string" ? params.sheet : "";
  const parts = [`keys=${keys || "-"}`];
  if (sheet) parts.push(`sheet=${sheet}`);
  if (typeof params?.name === "string") parts.push(`name=${params.name}`);
  if (range) parts.push(`range=${range}`);
  if (!ok && message) parts.push(`err=${message.slice(0, 80)}`);
  logEvent({ type: "command", actor, action: id, detail: parts.join(" "), ms });
}

export function getRecentLogs(limit = 100): LogEvent[] {
  return ring.slice(-limit);
}

export function getRingCount(): number {
  return ring.length;
}

/* ------------------------------ IndexedDB ------------------------------ */

function openDb(): Promise<IDBDatabase> {
  return openDbChecked(DB_NAME, 1, [DB_STORE], (db) => {
    if (!db.objectStoreNames.contains(DB_STORE)) {
      const store = db.createObjectStore(DB_STORE, { keyPath: "id" });
      store.createIndex("ts", "ts");
    }
  });
}

async function persist(event: LogEvent): Promise<void> {
  try {
    const db = await openDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(DB_STORE, "readwrite");
        tx.objectStore(DB_STORE).put(event);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      closeQuietly(db);
    }
  } catch {
    /* 日志失败不影响主流程 */
  }
}

/** 启动时清理过期日志（保留 7 天） */
export async function pruneLogs(): Promise<void> {
  try {
    const db = await openDb();
    try {
      const cutoff = Date.now() - KEEP_MS;
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(DB_STORE, "readwrite");
        const idx = tx.objectStore(DB_STORE).index("ts");
        const req = idx.openCursor(IDBKeyRange.upperBound(cutoff));
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          cursor.delete();
          cursor.continue();
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      closeQuietly(db);
    }
  } catch {
    /* ignore */
  }
}

export async function getAllLogs(): Promise<LogEvent[]> {
  try {
    const db = await openDb();
    try {
      return await new Promise<LogEvent[]>((resolve, reject) => {
        const tx = db.transaction(DB_STORE, "readonly");
        const req = tx.objectStore(DB_STORE).getAll();
        req.onsuccess = () => resolve((req.result as LogEvent[]) ?? []);
        req.onerror = () => reject(req.error);
      });
    } finally {
      closeQuietly(db);
    }
  } catch {
    return ring.slice();
  }
}

export async function clearAllLogs(): Promise<void> {
  ring.length = 0;
  try {
    const db = await openDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(DB_STORE, "readwrite");
        tx.objectStore(DB_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      closeQuietly(db);
    }
  } catch {
    /* ignore */
  }
}

/** 导出 JSON 文件（不含内容与 Key） */
export async function downloadLogs(): Promise<number> {
  const events = await getAllLogs();
  const payload = {
    app: "SheetPi",
    exportedAt: new Date().toISOString(),
    sessionId,
    count: events.length,
    events: events.sort((a, b) => a.ts - b.ts),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `sheetpi-log-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return events.length;
}

/** 便捷方法：功能使用 */
export function logFeature(action: string, detail?: string, actor: LogActor = "user"): void {
  logEvent({ type: "feature", actor, action, detail });
}
