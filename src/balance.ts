/** DeepSeek 余额缓存：持久化到 localStorage，刷新后仍显示；每 30 分钟自动刷新。 */
export interface BalanceCache {
  total: string;
  currency: string;
  available: boolean;
  updatedAt: number;
}

const KEY = "sheetpi.ai.balance.v1";

export function loadBalanceCache(): BalanceCache | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const b = JSON.parse(raw);
    if (!b || typeof b.total !== "string") return null;
    return {
      total: b.total,
      currency: String(b.currency ?? "CNY"),
      available: !!b.available,
      updatedAt: Number(b.updatedAt ?? 0),
    };
  } catch {
    return null;
  }
}

export function saveBalanceCache(b: Omit<BalanceCache, "updatedAt">): BalanceCache {
  const cache: BalanceCache = { ...b, updatedAt: Date.now() };
  try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch { /* ignore */ }
  return cache;
}
