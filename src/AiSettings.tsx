import type { AiPrefs } from "./aiPrefs";

export function AiAvatar({ hue, name, size = 26 }: { hue: number; name: string; size?: number }) {
  const letter = (name || "?").trim().slice(0, 1).toUpperCase() || "?";
  return (
    <span
      className="ai-avatar"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(10, Math.round(size * 0.42)),
        background: `linear-gradient(135deg, hsl(${hue} 72% 56%), hsl(${(hue + 46) % 360} 68% 46%))`,
      }}
      aria-hidden="true"
    >{letter}</span>
  );
}

interface Props {
  prefs: AiPrefs;
  onChange: (patch: Partial<AiPrefs>) => void;
  hasKey: boolean;
  onForgetKey: () => void;
  onOpenAgent: () => void;
}

/** 设置 · AI 页签：账号、模型、交互、上下文、隐私 */
export function AiSettings({ prefs, onChange, hasKey, onForgetKey, onOpenAgent }: Props) {
  return (
    <div className="ai-settings">
      <div className="pane-hint">AI 的账号、模型、回答习惯和上下文范围。修改即时生效。</div>

      <div className="settings-group">
        <div className="settings-group-title">账号</div>
        <div className="ai-account">
          <AiAvatar hue={prefs.avatarHue} name={prefs.nickname} size={40} />
          <div className="ai-account-main">
            <div className="ai-account-line">
              <input
                className="input ai-nickname"
                value={prefs.nickname}
                maxLength={12}
                onChange={(e) => onChange({ nickname: e.target.value })}
                placeholder="显示名"
              />
              <span className={"ai-conn" + (hasKey ? " on" : "")}>{hasKey ? "已连接" : "未连接"}</span>
            </div>
            <div className="ai-account-sub">
              {hasKey ? "使用 DeepSeek API Key（加密保存在本机）" : "填入 API Key 后启用 AI。DeepSeek 暂未开放第三方账号登录。"}
            </div>
          </div>
        </div>
        <div className="ai-avatar-hues">
          <span className="pref-note">头像颜色</span>
          {[222, 268, 318, 24, 142, 190].map((h) => (
            <button
              key={h}
              className={"ai-hue" + (prefs.avatarHue === h ? " on" : "")}
              style={{ background: `linear-gradient(135deg, hsl(${h} 72% 56%), hsl(${(h + 46) % 360} 68% 46%))` }}
              title={`色相 ${h}`}
              onClick={() => onChange({ avatarHue: h })}
            />
          ))}
        </div>
        <div className="ai-account-actions">
          <button className="btn" onClick={onOpenAgent}>打开 AI 侧栏</button>
          <button className="btn" onClick={onForgetKey} disabled={!hasKey}>清除已保存的 Key</button>
        </div>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">模型</div>
        <div className="pref-row">
          <div className="seg">
            <button className={"seg-btn" + (prefs.model === "deepseek-flash" ? " on" : "")}
              onClick={() => onChange({ model: "deepseek-flash" })}>deepseek-flash</button>
            <button className={"seg-btn" + (prefs.model === "deepseek-v4-pro" ? " on" : "")}
              onClick={() => onChange({ model: "deepseek-v4-pro" })}>deepseek-v4-pro</button>
          </div>
          <span className="pref-note">flash 更快更便宜，支持视觉；pro 适合复杂分析。默认 flash。</span>
        </div>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">交互</div>
        <div className="pref-row">
          <span className="pref-label">写操作确认</span>
          <div className="seg">
            {([["confirm", "每次"], ["danger", "仅危险"], ["silent", "后台"]] as const).map(([k, label]) => (
              <button key={k} className={"seg-btn" + (prefs.confirmMode === k ? " on" : "")}
                onClick={() => onChange({ confirmMode: k })}>{label}</button>
            ))}
          </div>
          <span className="pref-note">删除/覆盖/批量写在任何模式下都必须确认。</span>
        </div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={prefs.showToolCalls} onChange={(e) => onChange({ showToolCalls: e.target.checked })} />
            显示工具调用过程
          </label>
          <span className="pref-note">关闭后只显示结果与确认卡，界面更干净。</span>
        </div>
        <div className="pref-row">
          <span className="pref-label">回答风格</span>
          <div className="seg">
            <button className={"seg-btn" + (prefs.replyStyle === "concise" ? " on" : "")}
              onClick={() => onChange({ replyStyle: "concise" })}>简洁</button>
            <button className={"seg-btn" + (prefs.replyStyle === "detailed" ? " on" : "")}
              onClick={() => onChange({ replyStyle: "detailed" })}>详细</button>
          </div>
        </div>
        <div className="pref-row">
          <span className="pref-label">语言</span>
          <div className="seg">
            {([["auto", "跟随输入"], ["zh", "中文"], ["en", "English"]] as const).map(([k, label]) => (
              <button key={k} className={"seg-btn" + (prefs.language === k ? " on" : "")}
                onClick={() => onChange({ language: k })}>{label}</button>
            ))}
          </div>
        </div>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">上下文</div>
        <div className="pref-row">
          <span className="pref-label">默认操作域</span>
          <div className="seg">
            {([["selection", "当前选区"], ["focus", "焦点工作表"], ["sheet", "整表"]] as const).map(([k, label]) => (
              <button key={k} className={"seg-btn" + (prefs.contextScope === k ? " on" : "")}
                onClick={() => onChange({ contextScope: k })}>{label}</button>
            ))}
          </div>
          <span className="pref-note">说“这里/这块”时优先用选区；没有选区时回退到焦点工作表。</span>
        </div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={prefs.allowWholeSheet} onChange={(e) => onChange({ allowWholeSheet: e.target.checked })} />
            允许 AI 读取整表
          </label>
          <span className="pref-note">默认关闭；大表仍受单次 5000 格上限约束，避免一次传输过多数据。</span>
        </div>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">隐私</div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={prefs.rememberKey} onChange={(e) => onChange({ rememberKey: e.target.checked })} />
            记住 API Key（AES-GCM 加密保存到本机）
          </label>
          <span className="pref-note">关闭后只保存在当前页面内存；公共电脑请关闭。</span>
        </div>
        <div className="pref-row">
          <label className="pref-check">
            <input type="checkbox" checked={prefs.keepHistory} onChange={(e) => onChange({ keepHistory: e.target.checked })} />
            关闭侧栏后保留对话（仅本标签页）
          </label>
          <span className="pref-note">只存摘要与引用，不存单元格内容；刷新页面即清空。</span>
        </div>
        <div className="pane-hint" style={{ marginTop: 6 }}>
          数据流向：只把当前选区/结构摘要按需发送到 DeepSeek；Key 不写日志、不进对话历史。DeepSeek 暂未开放第三方账号登录，因此这里显示的是本机连接状态，不是 DeepSeek 账号头像。
        </div>
      </div>
    </div>
  );
}
