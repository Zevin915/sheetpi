/**
 * SheetPi 规模边界（单位：单元格 = 行 × 列，不是文件字节数）。
 * 这些是保守的工程阈值，不是 Excel 理论上限。
 */
export const LIMITS = {
  /** 超过它开始显示大文件提示，但仍用普通可编辑模式 */
  noticeCells: 500_000,
  /** 会话恢复/自动备份/大文档快照保护阈值 */
  sessionSkipCells: 500_000,
  /** Tauri(WKWebView) 普通可编辑模式的上限；超过改走稀疏窗口。
   *  Web(Chrome) 不套用这个阈值：同一文件 Chrome 约 2–3GB；Tauri WKWebView 当时 RSS 约 10GB（需复测口径）。 */
  tauriNormalMaxCells: 1_000_000,
  /** 稀疏窗口单次加载的最大行数（视口 + buffer） */
  sparseWindowRows: 400,
  /** SQLite 只读 SQL 窗口建索引的最大行数；超过走直接分页窗口 */
  sqlIndexMaxRows: 200_000,
  /** 多工作簿最多同时保留的已加载快照 */
  maxLoadedSnapshots: 5,
  /** Web 端超过此文件大小只给警告，不阻止；Web 仍走普通可编辑模式。
   *  实测 Chrome 40MB 级别文件约 2–3GB 内存，是否接受交给用户判断。 */
  webWarnBytes: 15 * 1024 * 1024,
} as const;
