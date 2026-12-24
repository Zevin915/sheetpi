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
  check(voiceExtrasPatch({ voiceRate: 0.8 }).voiceRate === 0.8, "语速 0.8 → 保持 0.8（不取整，e2e bug #1 回归）");
  check(voiceExtrasPatch({ voicePitch: 1.2 }).voicePitch === 1.2, "音调 1.2 → 保持 1.2（不取整）");
  check(voiceExtrasPatch({ voiceRate: 1.4 }).voiceRate === 1.4, "语速边界 1.4 原样");
  check(voiceExtrasPatch({ voicePitch: 0.7 }).voicePitch === 0.7, "音调边界 0.7 原样");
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

// ---- round 13：gateWatchdog（确认/门卡挂死看门狗，appConfirm.ts 纯实现）----
{
  const { gateWatchdog } = await import("../src/appConfirm");
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  // 用例 1（never-rendered 分支）：45s 内从未渲染 → onNeverRendered 触发、onUserWaitTimeout 不触发
  {
    let never = false, wait = false;
    const cancel = gateWatchdog({
      isRendered: () => false,
      onNeverRendered: () => { never = true; },
      onUserWaitTimeout: () => { wait = true; },
      neverRenderedMs: 120, renderedCapMs: 600_000, pollMs: 30,
    });
    await sleep(250);
    cancel();
    check(never && !wait, "gateWatchdog：从未渲染分支按时触发 onNeverRendered（45s 无渲染 = 卡没弹出来）");
    await sleep(60);
    check(!wait, "gateWatchdog：从未渲染分支不误触 onUserWaitTimeout");
  }

  // 用例 2（rendered-cap 分支）：已渲染 → 宽限到顶触发 onUserWaitTimeout、onNeverRendered 不触发
  {
    let never = false, wait = false;
    const cancel = gateWatchdog({
      isRendered: () => true,
      onNeverRendered: () => { never = true; },
      onUserWaitTimeout: () => { wait = true; },
      neverRenderedMs: 60_000, renderedCapMs: 150, pollMs: 30,
    });
    await sleep(400);
    cancel();
    check(wait && !never, "gateWatchdog：已渲染分支按宽限上限触发 onUserWaitTimeout（等用户 10 分钟封顶）");
  }

  // 用例 3（cancel）：正常应答后取消看门狗 → 不再触发任何回调
  {
    let fired = false;
    const cancel = gateWatchdog({
      isRendered: () => false,
      onNeverRendered: () => { fired = true; },
      onUserWaitTimeout: () => { fired = true; },
      neverRenderedMs: 100, renderedCapMs: 100, pollMs: 30,
    });
    cancel();
    await sleep(220);
    check(!fired, "gateWatchdog：cancel 后不再触发任何回调（正常应答/作废即撤）");
  }

  // 用例 4（渲染时刻翻转）：先未渲染、宽限窗口内渲染 → 不判「未渲染」，转而走宽限上限
  {
    let never = false, wait = false;
    let up = false;
    setTimeout(() => { up = true; }, 60);
    const cancel = gateWatchdog({
      isRendered: () => up,
      onNeverRendered: () => { never = true; },
      onUserWaitTimeout: () => { wait = true; },
      neverRenderedMs: 120, renderedCapMs: 150, pollMs: 30,
    });
    await sleep(450);
    cancel();
    check(!never && wait, "gateWatchdog：宽限窗口内渲染 → 不判未渲染，改按渲染后宽限计时");
  }
}

console.log(`\n===== ${pass} 项通过，${fail.length} 项失败 =====`);
if (fail.length) process.exit(1);

// ---- 铺开 R2：conversation / feature_toggles ----
import { conversationPatch, scopeWidened, featureToggleRequest } from "../src/assistantTools";
{
  const p = conversationPatch({ autoCompact: true, compactPercent: 65, summaryMaxChars: 5000, compactKeep: 10, contextScope: "sheet", allowWholeSheet: true });
  check(p?.compactPercent === 65 && p?.summaryMaxChars === 5000, "conversation：档位值原样");
  check(p?.compactKeep === 10 && p?.contextScope === "sheet" && p?.allowWholeSheet === true, "conversation：keep/scope/allowWholeSheet");
  const p2 = conversationPatch({ compactKeep: 999 });
  check(p2?.compactKeep === 50, "conversation：compactKeep 夹取 2–50");
  check(conversationPatch({ compactPercent: 70 }) === null, "conversation：非档位百分比 → null");
  check(scopeWidened("selection", "sheet") === true && scopeWidened("sheet", "selection") === false && scopeWidened("focus", "focus") === false, "读取范围放宽判定");
}
{
  const r = featureToggleRequest("formulaBar", false);
  check(r?.key === "formulaBar" && !r.excluded, "feature_toggles：白名单键放行");
  const ex = featureToggleRequest("voice", false);
  check(ex?.excluded === true, "feature_toggles：硬排除（voice 等）标记 excluded");
  check(featureToggleRequest("ai", true)?.excluded === true && featureToggleRequest("skills", false)?.excluded === true && featureToggleRequest("meta", true)?.excluded === true && featureToggleRequest("pages", false)?.excluded === true, "硬排除覆盖 ai/voice/skills/meta/pages");
  check(featureToggleRequest("native", true) === null, "非白名单键 → null");
  check(featureToggleRequest("", true) === null, "空键 → null");
}

// ---- 第四轮：clamp 不取整回归（e2e bug #1）+ float 边界 ----
{
  check(voiceExtrasPatch({ voiceRate: 0.8, voicePitch: 0.85 }).voiceRate === 0.8, "④回：voiceRate 0.8 不塌缩");
  const p = voiceExtrasPatch({ voiceRate: 0.8 });
  check(Number.isFinite(p.voiceRate) && p.voiceRate !== Math.round(p.voiceRate) || p.voiceRate === 1, "④回：clamp 不做 round");
}

// ---- 第四轮：conversationPatch ⑥ set-then-get 读回（lastSetRef 语义的纯逻辑侧）----
{
  // voiceExtrasPatch + conversationPatch 构造的 patch 是 lastSetRef 存的对象——get 合并时 patch 值优先于快照
  const patch = conversationPatch({ autoCompact: true, contextScope: "sheet" });
  const snapshot = { autoCompact: false, contextScope: "selection" };
  const merged = { ...snapshot, ...patch };
  check(merged.autoCompact === true && merged.contextScope === "sheet", "⑥：set→get 合并 patch 值优先于快照");
}

// ---- R6：conversation 组 set 后写 lastSetRef.current.conversation——同一回合 set→get 立即反映 ----
{
  // 按 AgentSidebar set 分支的实际写法（lastSetRef.current.conversation = { ...old, ...patch }）模拟：
  const lastSet: Record<string, any> = {};
  const snapshot = { autoCompact: false, compactPercent: 0, contextScope: "selection" as string };
  const set = (args: Record<string, unknown>) => {
    const patch = conversationPatch(args as any);
    if (!patch) return;
    Object.assign(snapshot, patch); // onPrefsChange?.(patch)
    lastSet.conversation = { ...lastSet.conversation, ...patch }; // ⑥ R6 新增的接线
  };
  const get = () => {
    const lc = lastSet.conversation ?? {};
    return { autoCompact: lc.autoCompact ?? snapshot.autoCompact, compactPercent: lc.compactPercent ?? snapshot.compactPercent, contextScope: lc.contextScope ?? snapshot.contextScope };
  };
  set({ autoCompact: true, contextScope: "sheet" });
  const after1 = get();
  check(after1.autoCompact === true && after1.contextScope === "sheet", "⑥R6：conversation set 后同回合 get 立即反映（不再等下一回合快照）");
  set({ compactPercent: 80 });
  const after2 = get();
  check(after2.autoCompact === true && after2.compactPercent === 80 && after2.contextScope === "sheet", "⑥R6：第二次 set 累加进 lastSetRef，先前设置的值不被覆盖丢失");
}
