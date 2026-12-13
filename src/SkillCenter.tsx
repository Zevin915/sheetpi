import { useMemo, useRef, useState } from "react";
import { IconPlus, IconTrash, IconSparkles, IconCheck } from "@tabler/icons-react";
import { deepseekComplete } from "./agent";
import { deleteSkill, saveSkills, toggleSkill, upsertSkill, type Skill } from "./skillStore";
import { useT } from "./i18n";
import { appConfirm } from "./appConfirm";

interface Props {
  skills: Skill[];
  apiKey: string;
  model: string;
  onChange: (list: Skill[]) => void;
  onClose: () => void;
}

export function SkillCenter({ skills, apiKey, model, onChange, onClose }: Props) {
  const { t, tf } = useT();
  const [activeId, setActiveId] = useState<string | null>(skills[0]?.id ?? null);
  const active = useMemo(() => skills.find((s) => s.id === activeId) ?? null, [skills, activeId]);
  const [draft, setDraft] = useState<{ id?: string; name: string; summary: string; body: string } | null>(null);
  const [suggest, setSuggest] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  function exportSkills() {
    const blob = new Blob([JSON.stringify(skills, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "sheetpi-skills.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function importSkills(file: File | null) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const arr = JSON.parse(String(reader.result));
        if (!Array.isArray(arr)) throw new Error(t("skills.badFormat"));
        const now = Date.now();
        const next = [...skills];
        for (const s of arr) {
          if (!s || !s.name) continue;
          next.push({
            id: `sk-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            name: String(s.name),
            summary: String(s.summary ?? ""),
            body: String(s.body ?? ""),
            enabled: false,
            createdAt: now,
            updatedAt: now,
          });
        }
        saveSkills(next);
        onChange(next);
      } catch (e: any) {
        setSuggest(tf("skills.importFailed", { msg: e?.message ?? e }));
      }
    };
    reader.readAsText(file);
  }

  const editing: { id?: string; name: string; summary: string; body: string } =
    draft ?? (active
      ? { id: active.id, name: active.name, summary: active.summary, body: active.body }
      : { name: "", summary: "", body: "" });
  const isNew = !editing.id;

  function edit(patch: Partial<{ name: string; summary: string; body: string }>) {
    setDraft({
      ...(draft ?? (active
        ? { id: active.id, name: active.name, summary: active.summary, body: active.body }
        : { name: "", summary: "", body: "" })),
      ...patch,
    });
  }

  function startNew() {
    setDraft({ name: "", summary: "", body: "" });
    setActiveId(null);
    setSuggest("");
  }

  function choose(id: string) {
    setDraft(null);
    setActiveId(id);
    setSuggest("");
  }

  function commit() {
    if (!editing.name.trim()) return;
    const next = upsertSkill(skills, {
      ...(editing.id ? { id: editing.id } : {}),
      name: editing.name.trim(),
      summary: editing.summary.trim(),
      body: editing.body,
    });
    saveSkills(next);
    onChange(next);
    const saved = next.find((s) => s.name === editing.name.trim());
    if (saved) setActiveId(saved.id);
    setDraft(null);
  }

  async function remove() {
    if (!active) return;
    if (!(await appConfirm(tf("skills.deleteConfirm", { name: active.name }), { danger: true }))) return;
    const next = deleteSkill(skills, active.id);
    saveSkills(next);
    onChange(next);
    setActiveId(next[0]?.id ?? null);
    setDraft(null);
  }

  async function optimize() {
    if (!apiKey.trim()) { setSuggest(t("skills.noKey")); return; }
    const target = editing;
    if (!target.name.trim() && !target.summary.trim() && !target.body.trim()) { setSuggest(t("skills.fillRequired")); return; }
    setBusy(true);
    setSuggest("");
    try {
      const text = await deepseekComplete({
        apiKey: apiKey.trim(),
        model,
        temperature: 0.4,
        messages: [
          { role: "system", content: "你是 SheetPi 表格助手技能编辑器。技能会被注入助手系统提示词，指导它完成某类表格任务。请检查技能并给出改进建议：1) 简介是否说清适用场景；2) 正文步骤是否可执行、是否引用正确任务；3) 是否缺验收标准。只输出建议（要点，≤300 字），不要重写全文。" },
          { role: "user", content: `名称：${target.name}\n简介：${target.summary}\n正文：\n${target.body.slice(0, 6000)}` },
        ],
      });
      setSuggest(text);
    } catch (e: any) {
      setSuggest(tf("skills.optimizeFailed", { msg: e?.message ?? e }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="skill-overlay" onClick={onClose}>
      <div className="skill-modal" onClick={(e) => e.stopPropagation()}>
        <div className="skill-head">
          <div className="skill-title">{t("skills.title")}</div>
          <div className="skill-head-actions">
            <button className="skill-btn" onClick={startNew}><IconPlus size={14} stroke={1.8} /> {t("skills.createNew")}</button>
            <button className="skill-btn" onClick={exportSkills}>{t("skills.export")}</button>
            <button className="skill-btn" onClick={() => fileRef.current?.click()}>{t("skills.import")}</button>
            <input ref={fileRef} type="file" accept="application/json" style={{ display: "none" }}
              onChange={(e) => { importSkills(e.target.files?.[0] ?? null); e.target.value = ""; }} />
            <button className="skill-btn" onClick={onClose}>{t("common.close")}</button>
          </div>
        </div>
        <div className="skill-body">
          <div className="skill-list">
            {skills.length === 0 && <div className="skill-empty">{t("skills.empty")}</div>}
            {skills.map((s) => (
              <div key={s.id} className={"skill-item" + (s.id === activeId ? " on" : "")} onClick={() => choose(s.id)}>
                <button className={"skill-check" + (s.enabled ? " on" : "")} title={s.enabled ? t("skills.enabled") : t("skills.disabled")}
                  onClick={(e) => { e.stopPropagation(); const next = toggleSkill(skills, s.id); saveSkills(next); onChange(next); }}>
                  {s.enabled ? <IconCheck size={13} stroke={2} /> : null}
                </button>
                <div className="skill-item-main">
                  <div className="skill-item-name">{s.name}</div>
                  <div className="skill-item-summary">{s.summary}</div>
                </div>
                <button className="skill-del" title={t("skills.delete")} onClick={async (e) => { e.stopPropagation(); if (!(await appConfirm(tf("skills.deleteConfirm", { name: s.name }), { danger: true }))) return; const next = deleteSkill(skills, s.id); saveSkills(next); onChange(next); if (s.id === activeId) setActiveId(next[0]?.id ?? null); }}>
                  <IconTrash size={13} stroke={1.8} />
                </button>
              </div>
            ))}
          </div>
          <div className="skill-editor">
            <div className="skill-field">
              <label>{t("skills.name")}</label>
              <input value={editing.name} placeholder={t("skills.namePlaceholder")}
                onChange={(e) => edit({ name: e.target.value })} />
            </div>
            <div className="skill-field">
              <label>{t("skills.summaryLabel")}</label>
              <textarea rows={2} value={editing.summary} placeholder={t("skills.summaryPlaceholder")}
                onChange={(e) => edit({ summary: e.target.value })} />
            </div>
            <div className="skill-field">
              <label>{t("skills.bodyLabel")}</label>
              <textarea rows={12} value={editing.body} placeholder={t("skills.bodyPlaceholder")}
                onChange={(e) => edit({ body: e.target.value })} />
            </div>
            <div className="skill-actions">
              <button className="skill-btn primary" onClick={commit} disabled={!editing.name.trim()}>{editing.id ? t("common.save") : t("skills.create")}</button>
              <button className="skill-btn" onClick={() => void optimize()} disabled={busy}><IconSparkles size={13} stroke={1.8} /> {busy ? t("skills.analyzing") : t("skills.aiSuggest")}</button>
              {active && !draft && active.history?.length ? (
                <button className="skill-btn" onClick={() => {
                  const prev = active.history![0];
                  const next = upsertSkill(skills, { id: active.id, name: active.name, summary: prev.summary, body: prev.body });
                  saveSkills(next);
                  onChange(next);
                  setActiveId(active.id);
                }}>{t("skills.rollback")}</button>
              ) : null}
              {active && !draft && <button className="skill-btn danger" onClick={remove}><IconTrash size={13} stroke={1.8} /> {t("common.delete")}</button>}
              <span className="skill-hint">{isNew ? t("skills.createAfterFill") : active?.enabled ? t("skills.enabledNote") : t("skills.disabled")}</span>
            </div>
            {suggest && <div className="skill-suggest"><div className="skill-suggest-head">{t("skills.aiSuggest")}</div><pre>{suggest}</pre></div>}
          </div>
        </div>
      </div>
    </div>
  );
}
