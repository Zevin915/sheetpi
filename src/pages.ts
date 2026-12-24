/** HTML 页面：与表格并列的“页面”，背后是 iframe 沙箱里的 HTML。 */
export interface PageDoc {
  id: string;
  title: string;
  html: string;
  createdAt: number;
  updatedAt: number;
}

export function createPage(title: string, html: string): PageDoc {
  const now = Date.now();
  return {
    id: `page-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    title: String(title || "页面").slice(0, 60),
    html: String(html || ""),
    createdAt: now,
    updatedAt: now,
  };
}

/** 空白页面模板（AI 生成前可先用它占位） */
export const BLANK_PAGE_HTML = `<!doctype html>
<html lang="zh">
<head><meta charset="utf-8"><style>
  html,body{height:100%;margin:0;background:#fff;color:#0f172a;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;}
  .wrap{height:100%;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:8px;}
  h1{font-size:16px;margin:0;font-weight:600;}
  p{font-size:12px;color:#64748b;margin:0;}
</style></head>
<body><div class="wrap"><h1>新页面</h1><p>在页面里放 HTML / CSS / JS / Canvas 动画。</p></div></body>
</html>`;

/**
 * 页面目标解析（纯函数，Node 可测）：id 优先，其次 index（1 起，按列表顺序）；
 * 都解析不到返回 null。task(page-open)/task(page-export) 共用——"打开第 2 个页面"就是 index=2。
 */
export function resolvePage<T extends { id: string; title: string }>(list: T[], id?: string, index?: number): T | null {
  const wantedId = String(id ?? "").trim();
  if (wantedId) {
    const hit = list.find((x) => x.id === wantedId);
    if (hit) return hit;
  }
  const i = Math.trunc(Number(index));
  if (Number.isFinite(i) && i >= 1 && i <= list.length) return list[i - 1];
  return null;
}
