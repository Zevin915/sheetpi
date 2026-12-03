/**
 * 智能助手用量统计：按天累计 token 与估算费用。
 *
 * 说明：
 * - token 来自 API 响应的 usage（含缓存命中数时分开计价）。
 * - 价格按 DeepSeek 官方 off-peak 价（$/1M），汇率估算 7.2 换算成 ¥；仅作参考，不是账单。
 * - 只存本机 localStorage；不记录内容。
 */
export interface UsageRow {
  date: string;
  prompt: number;
  completion: number;
  cacheHit: number;
  calls: number;
  cost: number; // ¥
}

const KEY = "sheetpi.ai.usage.v1";
const RATE = 7.2;

const PRICE: Record<string, { miss: number; hit: number; out: number }> = {
  "deepseek-flash": { miss: 0.15, hit: 0.003, out: 0.6 },
  "deepseek-v4-pro": { miss: 0.66, hit: 0.022, out: 1.98 },
};

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function load(): UsageRow[] {
  try {
    const arr = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function save(rows: UsageRow[]): void {
  try { localStorage.setItem(KEY, JSON.stringify(rows.slice(-60))); } catch { /* ignore */ }
}

export function addUsage(model: string, usage: { prompt_tokens?: number; completion_tokens?: number; prompt_cache_hit_tokens?: number }): void {
  const prompt = Number(usage.prompt_tokens ?? 0);
  const completion = Number(usage.completion_tokens ?? 0);
  if (!prompt && !completion) return;
  const hit = Math.max(0, Number(usage.prompt_cache_hit_tokens ?? 0));
  const miss = Math.max(0, prompt - hit);
  const p = PRICE[model] ?? PRICE["deepseek-flash"];
  const cost = ((miss * p.miss + hit * p.hit + completion * p.out) / 1_000_000) * RATE;
  const rows = load();
  const key = todayKey();
  let row = rows.find((r) => r.date === key);
  if (!row) {
    row = { date: key, prompt: 0, completion: 0, cacheHit: 0, calls: 0, cost: 0 };
    rows.push(row);
  }
  row.prompt += prompt;
  row.completion += completion;
  row.cacheHit += hit;
  row.calls += 1;
  row.cost += cost;
  save(rows);
}

export function getTodayUsage(): UsageRow {
  const key = todayKey();
  return load().find((r) => r.date === key) ?? { date: key, prompt: 0, completion: 0, cacheHit: 0, calls: 0, cost: 0 };
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

export function formatCost(cost: number): string {
  if (cost <= 0) return "¥0.00";
  if (cost < 0.01) return "<¥0.01";
  return `¥${cost.toFixed(2)}`;
}
