import type { FeatureDef } from "./appHelpers";

/** 一族开关：一个一级开关，加上挂在它下面的细分开关 */
export type FeatureBlock = { item: FeatureDef; subs: FeatureDef[] };

/**
 * 把一组开关排成“块”：细分开关（subOf）紧跟在它的宿主总开关后面，作为一个整体渲染。
 * 以前细分开关和别的开关一起排进两列网格，同一个总开关的子项被排散（一个在右列第一行、两个在左列第二行），
 * 缩进忽有忽无，看不出谁属于谁（2026-11-27 用户看设置页觉得“歪歪斜斜”）。
 * 宿主不在这一组里的孤儿细分开关照常单独成块，不会丢。纯函数，Node 里可测。
 */
export function featureBlocksOf(items: FeatureDef[]): FeatureBlock[] {
  const out: FeatureBlock[] = items
    .filter((f) => !f.subOf)
    .map((item) => ({ item, subs: items.filter((f) => f.subOf === item.key) }));
  const covered = new Set(out.flatMap((b) => b.subs.map((f) => f.key)));
  for (const f of items) if (f.subOf && !covered.has(f.key)) out.push({ item: f, subs: [] });
  return out;
}
