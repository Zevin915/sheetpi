/**
 * 智能助手对话的本地持久化（IndexedDB）。
 *
 * 存：UI 消息（摘要） + 模型历史（含工具调用） + 标题/时间/归档标记。
 * 不存：API Key（由 keystore 单独加密）。
 * 刷新后恢复最近未归档会话；可保留多个会话并归档。
 */
import { closeQuietly, openDbChecked } from "./idbHealth";

export interface StoredConversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  messages: any[];
  history: any[];
}

const DB_NAME = "sheetpi-chat";
const STORE = "conversations";

function openDb(): Promise<IDBDatabase> {
  return openDbChecked(DB_NAME, 1, [STORE], (db) => {
    if (!db.objectStoreNames.contains(STORE)) {
      const store = db.createObjectStore(STORE, { keyPath: "id" });
      store.createIndex("updatedAt", "updatedAt");
    }
  });
}

export async function listConversations(): Promise<StoredConversation[]> {
  try {
    const db = await openDb();
    try {
      return await new Promise<StoredConversation[]>((resolve, reject) => {
        const tx = db.transaction(STORE, "readonly");
        const req = tx.objectStore(STORE).getAll();
        req.onsuccess = () => {
          const rows = ((req.result as StoredConversation[]) ?? []).sort((a, b) => b.updatedAt - a.updatedAt);
          resolve(rows);
        };
        req.onerror = () => reject(req.error);
      });
    } finally {
      closeQuietly(db);
    }
  } catch {
    return [];
  }
}

export async function getConversation(id: string): Promise<StoredConversation | null> {
  try {
    const db = await openDb();
    try {
      return await new Promise<StoredConversation | null>((resolve, reject) => {
        const tx = db.transaction(STORE, "readonly");
        const req = tx.objectStore(STORE).get(id);
        req.onsuccess = () => resolve((req.result as StoredConversation) ?? null);
        req.onerror = () => reject(req.error);
      });
    } finally {
      closeQuietly(db);
    }
  } catch {
    return null;
  }
}

export async function putConversation(conv: StoredConversation): Promise<void> {
  try {
    const db = await openDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).put(conv);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      closeQuietly(db);
    }
  } catch {
    /* 忽略：持久化失败不影响对话 */
  }
}

export async function deleteConversation(id: string): Promise<void> {
  try {
    const db = await openDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).delete(id);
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
