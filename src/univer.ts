// Univer 初始化：开源 core + filter 预设，中文界面（仅桌面 Web）
import { createUniver, LocaleType, mergeLocales, type FUniver } from "@univerjs/presets";
import { UniverSheetsCorePreset } from "@univerjs/preset-sheets-core";
import { IShortcutService, KeyCode, MetaKeys } from "@univerjs/preset-sheets-core";
import zhCNCore from "@univerjs/preset-sheets-core/locales/zh-CN";
import enUSCore from "@univerjs/preset-sheets-core/locales/en-US";
import { UniverSheetsFilterPreset } from "@univerjs/preset-sheets-filter";
import zhCNFilter from "@univerjs/preset-sheets-filter/locales/zh-CN";
import enUSFilter from "@univerjs/preset-sheets-filter/locales/en-US";
import "@univerjs/preset-sheets-core/lib/index.css";
import "@univerjs/preset-sheets-filter/lib/index.css";
import { registerSheetPiFormulas } from "./customFormulas";
import { getLang, onLangChange } from "./i18n";

let univerAPI: FUniver | null = null;

export function initUniver(container: HTMLElement): FUniver {
  if (univerAPI) return univerAPI;
  const zh = mergeLocales(zhCNCore, zhCNFilter);
  const en = mergeLocales(enUSCore, enUSFilter);
  const { univer, univerAPI: api } = createUniver({
    locale: getLang() === "en-US" ? LocaleType.EN_US : LocaleType.ZH_CN,
    locales: {
      [LocaleType.ZH_CN]: zh,
      [LocaleType.EN_US]: en,
    },
    presets: [
      UniverSheetsCorePreset({
        container,
        // 隐藏 Univer 自带的功能区（开始/公式/数据/视图标签 + 工具栏），
        // 常用功能由我们的精简格式栏提供（见 App.tsx）
        header: false,
        toolbar: false,
        contextMenu: true,
        formulaBar: false,
      } as any),
      UniverSheetsFilterPreset(),
    ],
  });
  univerAPI = api;
  registerSheetPiFormulas(api);
  // Windows 测试 ⑧：屏蔽 Univer 原生的 Cmd/Ctrl+D「向下填充」快捷键，让填充只剩应用侧一条路径。
  // 根因链（Windows 上 Ctrl+D 要按两次撤销）：
  //   1) Univer sheets-ui 自带 CopyDownShortcutItem（KeyCode.D | MetaKeys.CTRL_COMMAND →
  //      SheetCopyDownCommand → AutoFillCommand），在网格上下文前置条件通过时会真的执行填充；
  //   2) 它的 ShortcutService 监听 window 捕获阶段 keydown，且派发候选前不看 defaultPrevented——
  //      应用自己的 Ctrl+D 处理器（App.tsx）虽然也 preventDefault，拦不住它；
  //   3) 于是同一按键触发两次填充：应用侧一次（runUndoGrouped 包住，本身是一个撤销单元），
  //      引擎原生 AutoFillCommand 独立再记一个撤销单元 → 撤销栈两项，Ctrl+Z 要按两次
  //      （第一次撤掉一个填充，肉眼无变化；第二次才回到填充前）。工具栏撤销走同一个栈，同样两步。
  //   4) Mac 浏览器实测只有一步：说明该环境下原生项的前置条件/派发没有命中（浏览器宿主差异，
  //      Windows 桌面端需实测确认修复后回到一步）。
  // 修法：用同一个绑定注册一个更高优先级的快捷项，指向 CommandService 默认注册的空命令
  //   NilCommand（id "nil"，无副作用）。ShortcutService 每个按键只挑一个候选（priority 降序、
  //   前置条件通过的第一个），原生 CopyDownShortcutItem 被顶掉不再执行；App.tsx 的填充处理器
  //   照旧走 runUndoGrouped = 恰好一个撤销单元。副作用：单行选区按 Ctrl+D 原生会「复制上一行」，
  //   现在统一为不动作——与 Mac 浏览器上观察到的行为一致，两个平台对齐。
  try {
    const injector = (univer as any).__getInjector?.();
    injector?.get?.(IShortcutService)?.registerShortcut?.({
      id: "nil",
      binding: KeyCode.D | MetaKeys.CTRL_COMMAND,
      priority: 1000,
    });
  } catch { /* 拿不到快捷键服务时保持现状（不影响初始化） */ }
  // 语言切换：Univer 的 LocaleService 支持运行时 setLocale（带变更通知），引擎自带的右键菜单、
  // 筛选面板等会跟着变，**不需要重建表格实例**（重建会丢当前编辑状态）。
  try {
    const injector = (univer as any).__getInjector?.();
    const localeService = injector?.get?.("ILocaleService");
    if (localeService) {
      onLangChange((lang) => {
        try { localeService.setLocale(lang === "en-US" ? LocaleType.EN_US : LocaleType.ZH_CN); } catch { /* 忽略：极端情况下切不过去也不该崩 */ }
      });
    }
  } catch { /* 拿不到 injector 就保持初始语言 */ }
  // 兜底：部分环境下 Univer 空白工作簿的初始渲染不触发（懒渲染依赖 rAF/焦点），
  // 初始化后主动补发 resize 唤醒重绘（对已正常的环境无副作用）
  for (const delay of [400, 1200, 2500]) {
    setTimeout(() => window.dispatchEvent(new Event("resize")), delay);
  }
  return univerAPI;
}

export function getAPI(): FUniver {
  if (!univerAPI) throw new Error("Univer 未初始化");
  return univerAPI;
}
