/**
 * assistantTools 的纯逻辑（2026-12-24，Node 可测）：
 *  - memory 工具：把用户的长期偏好/指令写进 aiPrefs.customInstructions（每行一条、≤500 字、下一轮生效）；
 *  - voice_settings 工具：把模型给的参数整理成 aiPrefs patch（合法字段才进 patch）。
 * AgentSidebar 的工具分支只负责调用这些纯函数、把结果落回 updateAiPrefs / 弹确认卡。
 */
import type { AiPrefs } from "./aiPrefs";

export const MEMORY_MAX_CHARS = 500;

/** 条目 = customInstructions 按行拆、去首尾空白、去空行 */
export function listMemoryEntries(ci: string): string[] {
  return String(ci ?? "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
}

export function addMemoryEntry(ci: string, entry: string): { ok: boolean; text: string; note?: string } {
  const e = String(entry ?? "").trim().replace(/\r?\n+/g, " ");
  if (!e) return { ok: false, text: String(ci ?? ""), note: "entry 为空" };
  const lines = listMemoryEntries(ci);
  if (lines.some((l) => l === e)) return { ok: false, text: String(ci ?? ""), note: "已存在相同条目" };
  const joined = [...lines, e].join("\n");
  if (joined.length > MEMORY_MAX_CHARS) {
    return { ok: false, text: String(ci ?? ""), note: `超出上限：customInstructions ≤${MEMORY_MAX_CHARS} 字（现有 ${String(ci ?? "").length} 字，新条目 ${e.length} 字）；请先删掉一些条目` };
  }
  return { ok: true, text: joined };
}

export function removeMemoryEntry(ci: string, index: number): { ok: boolean; text: string; removed?: string; note?: string } {
  const lines = listMemoryEntries(ci);
  const i = Math.trunc(Number(index));
  if (!(i >= 1 && i <= lines.length)) {
    return { ok: false, text: String(ci ?? ""), note: lines.length ? `条目编号超出范围（1–${lines.length}）` : "还没有任何条目" };
  }
  const removed = lines[i - 1];
  lines.splice(i - 1, 1);
  return { ok: true, text: lines.join("\n"), removed };
}

/**
 * voice_settings 的 set 参数 → aiPrefs patch（纯函数）：只收合法字段，别的一律忽略；
 * 返回 null = 没有可用的修改字段（让模型改用 get）。realtimeRequireWake 也接受 "on"/"off" 字符串（模型常这么写）。
 */
export function voiceSettingsPatch(args: { realtimeRequireWake?: boolean | string; wakeWord?: string }): Partial<AiPrefs> | null {
  const patch: Partial<AiPrefs> = {};
  const rw = (args as any)?.realtimeRequireWake;
  if (typeof rw === "boolean") patch.realtimeRequireWake = rw;
  else if (rw === "on" || rw === "开") patch.realtimeRequireWake = true;
  else if (rw === "off" || rw === "关") patch.realtimeRequireWake = false;
  const ww = String((args as any)?.wakeWord ?? "").trim();
  if (ww) patch.wakeWord = ww.slice(0, 30);
  return Object.keys(patch).length ? patch : null;
}
