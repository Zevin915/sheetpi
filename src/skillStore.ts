/**
 * 技能库：本地 Markdown 技能。
 * 技能 = 名称 + 简要描述（summary）+ 详细内容（body，Markdown）。
 * 勾选启用的技能会注入系统提示词（summary + body）。
 */
export interface Skill {
  id: string;
  name: string;
  summary: string;
  body: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  /** 历史版本（最近 8 个），用于回滚 */
  history?: { summary: string; body: string; updatedAt: number }[];
}

const KEY = "sheetpi.skills.v1";

const SEEDS: Omit<Skill, "id" | "createdAt" | "updatedAt">[] = [
  {
    name: "表格体检",
    summary: "检查当前表的空列、重复行、数值列异常和表头缺失，输出问题清单，不直接改表。",
    body: `# 表格体检\n\n按顺序检查当前数据区（含表头）：\n1. 空列/空行：整列为空、表头缺失。\n2. 重复：按关键列（或整行）标记重复，报告数量与位置。\n3. 数值列：最小值/最大值/均值，标出明显离群（如超过均值 3 倍）。\n4. 文本数字：应转数值但仍是文本的单元格。\n5. 日期列：无法解析的日期。\n\n输出：问题清单（工作表/区域/数量/建议动作），不要直接修改；用户确认后再执行修复任务。`,
    enabled: false,
  },
  {
    name: "报表美化",
    summary: "把当前表整成可交付报表：表头深色白字、冻结首行、列宽自适应、数值右对齐、千分位。",
    body: `# 报表美化\n\n1. 选中表头行，执行「美化表头」。\n2. 冻结首行（freeze rows=1）。\n3. 数值列设置千分位（format numfmt #,##0.00）。\n4. 列宽自适应（resize auto）。\n5. 首列左对齐，数值右对齐。\n\n改完说明改了哪些区域；不要改数据本身。`,
    enabled: false,
  },
];

export function loadSkills(): Skill[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr.filter((s) => s && s.name);
    }
  } catch { /* ignore */ }
  const now = Date.now();
  const seeds: Skill[] = SEEDS.map((s, i) => ({
    ...s, id: `seed-${i + 1}`, createdAt: now, updatedAt: now,
  }));
  saveSkills(seeds);
  return seeds;
}

export function saveSkills(list: Skill[]): void {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* ignore */ }
}

export function upsertSkill(list: Skill[], patch: Partial<Skill> & { name: string }): Skill[] {
  const now = Date.now();
  if (patch.id) {
    return list.map((s) => (s.id === patch.id
      ? {
          ...s,
          ...patch,
          updatedAt: now,
          history: [{ summary: s.summary, body: s.body, updatedAt: s.updatedAt }, ...(s.history ?? [])].slice(0, 8),
        }
      : s));
  }
  const skill: Skill = {
    id: `sk-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: patch.name,
    summary: patch.summary ?? "",
    body: patch.body ?? "",
    enabled: patch.enabled ?? false,
    createdAt: now,
    updatedAt: now,
  };
  return [...list, skill];
}

export function deleteSkill(list: Skill[], id: string): Skill[] {
  return list.filter((s) => s.id !== id);
}

export function toggleSkill(list: Skill[], id: string): Skill[] {
  return list.map((s) => (s.id === id ? { ...s, enabled: !s.enabled, updatedAt: Date.now() } : s));
}

export function skillByName(list: Skill[], name: string): Skill | null {
  const n = name.replace(/^\//, "").trim();
  return list.find((s) => s.name === n) ?? list.find((s) => s.name.replace(/\s+/g, "") === n.replace(/\s+/g, "")) ?? null;
}

/** 注入系统提示词：只包含已启用技能 */
export function skillsPrompt(list: Skill[]): string {
  const on = list.filter((s) => s.enabled);
  if (!on.length) return "";
  return on.map((s) => `### 技能：${s.name}\n${s.summary}\n\n${s.body}`).join("\n\n");
}
