export interface DataQueryResult {
  columns: string[];
  rows: any[][];
  hasMore: boolean;
}

interface Pending { resolve: (v: any) => void; reject: (e: any) => void; }

export class DataStore {
  private worker: Worker;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private ready = false;
  headers: string[] = [];
  columns: string[] = [];
  aliases: string[] = [];

  constructor() {
    this.worker = new Worker(new URL("./dataStore.worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (e: MessageEvent) => {
      const m = e.data;
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.ok) p.resolve(m);
      else p.reject(new Error(m.error || "数据层错误"));
    };
    this.worker.onerror = (e) => {
      for (const p of this.pending.values()) p.reject(new Error(e.message || "数据 Worker 错误"));
      this.pending.clear();
    };
  }

  private call<T = any>(payload: any): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ ...payload, id });
    });
  }

  async start(headers: string[]): Promise<void> {
    const r = await this.call({ type: "start", headers });
    this.headers = r.headers ?? headers;
    this.columns = r.columns ?? this.headers;
    this.aliases = r.aliases ?? this.columns.map((_, i) => `c${i}`);
    this.ready = true;
  }

  async append(rows: any[][]): Promise<void> {
    if (!this.ready) throw new Error("数据表尚未初始化");
    await this.call({ type: "append", rows });
  }

  async finish(): Promise<number> {
    const r = await this.call<{ rows: number }>({ type: "finish" });
    return Number(r.rows ?? 0);
  }

  async query(sql: string, page = 0, pageSize = 100): Promise<DataQueryResult> {
    const r = await this.call<any>({ type: "query", sql, page, pageSize });
    return { columns: r.columns ?? [], rows: r.rows ?? [], hasMore: !!r.hasMore };
  }

  async close(): Promise<void> {
    try { await this.call({ type: "close" }); } catch { /* ignore */ }
    this.worker.terminate();
    this.ready = false;
  }
}
