// ② 透视表动态刷新（2026-12-18，主人反馈「透视表是动态的」）：源表变更事件 → 按名单自动重算。
// 触发与防抖在 App 的命令监听器里（值相关 mutation 白名单 + 尾缘防抖 1.5s + 自己的写链不自激），
// 重算走 refreshPivot({ names }) 既有管线（与手动刷新、面板改档同一套 compute/render/写静态区）。
// 本文件只放纯函数（目标收集），不依赖 DOM / Univer，Node 测试可直接 import。

/** 编辑停 1.5 秒后自动刷（任务口径「编辑停 1-2 秒」；连续输入每格提交都重置计时，只刷最后一拍） */
export const PIVOT_AUTO_REFRESH_DEBOUNCE_MS = 1500;

/**
 * 值相关 mutation 白名单（App 命令监听器用）：只有这些才可能改透视结果。
 * 列宽/行高/样式/改名/排序标签/冻结/筛选这类外观与结构变更不触发（大表重算节流）；
 * 改日期列数字格式会让标签变——这类走手动刷新（工具条「刷新」），不自动。
 */
export const PIVOT_AUTO_VALUE_MUTATION_RX =
  /^sheet\.mutation\.(set-range-values|move-range|move-rows|move-columns|insert-row|remove-rows|insert-col|remove-col|reorder-range)$/;

export interface AutoRefreshSessionDefLike {
  spec?: { name?: string; source?: { sheet?: string } } | null;
}

export interface AutoRefreshImportedEntry {
  name: string;
  sourceSheet: string;
  /** 原始部件记录的源表 sheetId（改名跟随用；没有就按名对） */
  sourceSheetId?: string;
}

export interface AutoRefreshTargetSet {
  /** 会话 def 名单（refreshPivot 的 names） */
  defNames: string[];
  /** 导入表名单（refreshPivot 的 names，走导入分支） */
  importedNames: string[];
}

/**
 * 被改的表 → 需要重算的透视表名单（纯函数，单测入口）：
 *  - 会话 def：spec.source.sheet 与被改表名相同；
 *  - 导入表：源表名相同，或记录的 sourceSheetId 与被改表 id 相同（改名跟随）。
 * 名单去重、保序（会话在前、导入在后）；级联（A 的宿主表是 B 的源表）本轮不做——
 * 我们自己的写链触发的 mutation 被防自激闸拦下，不会连环刷。
 */
export function collectAutoRefreshTargets(
  changedSheetId: string,
  changedSheetName: string,
  defs: AutoRefreshSessionDefLike[],
  importedEntries: AutoRefreshImportedEntry[],
): AutoRefreshTargetSet {
  const defNames: string[] = [];
  const importedNames: string[] = [];
  const seen = new Set<string>();
  for (const def of defs) {
    const name = def?.spec?.name ?? "";
    const src = def?.spec?.source?.sheet ?? "";
    if (!name || !src || seen.has(name)) continue;
    if (src === changedSheetName) {
      seen.add(name);
      defNames.push(name);
    }
  }
  for (const e of importedEntries) {
    if (!e?.name || seen.has(e.name)) continue;
    const idHit = !!e.sourceSheetId && !!changedSheetId && e.sourceSheetId === changedSheetId;
    const nameHit = !!e.sourceSheet && e.sourceSheet === changedSheetName;
    if (nameHit || idHit) {
      seen.add(e.name);
      importedNames.push(e.name);
    }
  }
  return { defNames, importedNames };
}
