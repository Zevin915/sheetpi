/**
 * 语言包的结构类型：**键结构来自中文包，叶子放宽成 string**。
 *
 * 不能直接用 `typeof zhCN`：中文包带 `as const`，叶子是字面量类型（"保存"），拿它标注英文包就等于要求英文译文
 * 和中文一字不差，永远编译不过（2026-12-04 骨架自检时踩到）。DeepWiden 只把叶子放宽，键的结构原样保留：
 * 英文包漏一个键、多一个键、嵌套层级不对，tsc 照样报错。
 */
import type { zhCN } from "./zh-CN";

/** 递归放宽：字符串叶子 → string，数组元素也一起放宽，对象 → 同结构递归。
 *  数组要特别处理：中文包带 as const，数组会变成只读元组（readonly ["自然语言", …]），
 *  元素是字面量类型；不放宽的话英文数组永远对不上（2026-12-04 加帮助条目时踩到）。 */
export type DeepWiden<T> = T extends string
  ? string
  : T extends readonly (infer U)[]
    ? readonly DeepWiden<U>[]
    : { [K in keyof T]: DeepWiden<T[K]> };

export type MessageTree = DeepWiden<typeof zhCN>;
