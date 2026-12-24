// 设置类工具（铺开 R1）纯逻辑测试：patch 白名单校验 / 夹取 / 永不开放护栏
// 运行：pnpm tsx scripts/test-assistant-tools.ts
import {
  voiceExtrasPatch, appearancePatch, replyPatch, companionPatch, autosavePatch,
  findNeverKeys, NEVER_OPEN_KEYS,
} from "../src/assistantTools";

let pass = 0;
const fail: string[] = [];
function check(cond: unknown, msg: string) {
  if (cond) { pass++; console.log("ok:   " + msg); }
  else { fail.push(msg); console.log("FAIL: " + msg); }
}

// ---- voice_settings 扩参 ----
{
  const p = voiceExtrasPatch({ voiceRate: 2, voicePitch: 0.1, ttsVoice: "tide", voiceSensitivity: "HIGH", voicePanelMinimized: true, voiceName: "  我的系统音  " });
  check(p?.voiceRate === 1.4, "语速 2 → 夹取到 1.4");
  check(p?.voicePitch === 0.7, "音调 0.1 → 夹取到 0.7");
  check(p?.ttsVoice === "tide" && p?.voiceSensitivity === "high", "音色与敏感度枚举（大小写归一）");
  check(p?.voiceName === "我的系统音", "声音名去空白");
  { const p = voiceExtrasPatch({ voiceRate: "abc" }); check(!p || p.voiceRate === undefined || p.voiceRate === 1, "非数字语速忽略或回落默认"); }
  check(voiceExtrasPatch({}) === null, "空参数 → null");
}

// ---- appearance_settings ----
{
  const p = appearancePatch({ iconSize: "large", theme: "Winter", hoverSpeed: "fast", agentWidthPx: 999 });
  check(p?.ui.iconSize === "large", "图标大小枚举");
  check(p?.ui.theme === "winter", "主题枚举（大小写归一，六主题全收）");
  check(p?.ui.hoverSpeed === "fast", "菜单收起速度枚举");
  check(p?.agentWidthPx === 560, "宽度 999 → 夹取 560");
  const p2 = appearancePatch({ agentWidthPx: 344 });
  check(p2?.agentWidthPx === 344 && Object.keys(p2.ui).length === 0, "档位 344 原样");
  check(appearancePatch({ theme: "purplish" }) === null, "非法主题 → null");
}

// ---- reply_settings ----
{
  const p = replyPatch({ replyStyle: "detailed", language: "en", showToolCalls: false });
  check(p?.replyStyle === "detailed" && p?.language === "en" && p?.showToolCalls === false, "回答偏好三字段");
  check(replyPatch({ language: "ui-language" }) === null, "UI 语言不在枚举 → null（UI 语言不是回答语言）");
}

// ---- companion_settings ----
{
  const p = companionPatch({ trigger: "2s", objects: { chart: true, junk: false, range: false }, tellAi: false });
  check(p?.trigger === "2s", "伴随触发时机枚举");
  check(JSON.stringify(p?.objects) === JSON.stringify({ chart: true, range: false }), "objects 只收六个合法键（junk 丢弃）");
  check(companionPatch({ trigger: "always" }) === null, "非法触发时机 → null");
}

// ---- autosave_settings ----
{
  const p = autosavePatch({ autoSave: false, logEnabled: true });
  check(p?.autoSave === false && p?.logEnabled === true, "自动保存/日志两字段");
  check(autosavePatch({ autoSave: "yes" }) === null, "非布尔自动保存 → null");
}

// ---- 永不开放护栏 ----
{
  const p = { agentKey: "sk-xxx", model: "deepseek-v4-pro" } as Record<string, unknown>;
  const blocked = findNeverKeys(p);
  check(blocked.includes("agentKey") && blocked.includes("model"), "护栏：敏感键命中");
  check(findNeverKeys({ theme: "dark" }).length === 0, "护栏：正常 patch 放行");
  check(NEVER_OPEN_KEYS.includes("provider") && NEVER_OPEN_KEYS.includes("permissionMode"), "护栏清单含 provider/permissionMode");
}

console.log(`\n===== ${pass} 项通过，${fail.length} 项失败 =====`);
if (fail.length) process.exit(1);
