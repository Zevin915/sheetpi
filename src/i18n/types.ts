/**
 * 语言包的结构类型：**键结构来自中文包，叶子放宽成 string**。
 *
 * 不能直接用 `typeof zhCN`：中文包带 `as const`，叶子是字面量类型（"保存"），拿它标注英文包就等于要求英文译文
 * 和中文一字不差，永远编译不过（2026-12-04 骨架自检时踩到）。DeepWiden 只把叶子放宽，键的结构原样保留：
 * 英文包漏一个键、多一个键、嵌套层级不对，tsc 照样报错。
 */
import type { zhCN } from "./zh-CN";

/** 递归放宽：字符串叶子 → string，对象 → 同结构递归，其余类型原样 */
export type DeepWiden<T> = T extends string ? string : T extends readonly unknown[] ? T : { [K in keyof T]: DeepWiden<T[K]> };

export type MessageTree = DeepWiden<typeof zhCN>;
