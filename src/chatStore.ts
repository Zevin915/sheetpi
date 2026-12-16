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
  /**
   * 会话归属的工作簿（Univer unit id）+ 当时的名字。
   * docs/smoke-20261216-batch-ops.md §10：以前会话只按「最近未归档」恢复，新工作簿默认名
   * 「工作簿1.xlsx」会继承同名旧会话。带上 docId 后，恢复优先取当前文档自己的会话；
   * 老记录没有这个字段（undefined），恢复逻辑对它们保持旧行为。
   */
  docId?: string;
  docName?: string;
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
