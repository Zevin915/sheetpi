// Univer 初始化：开源 core + filter 预设，中文界面（仅桌面 Web）
import { createUniver, LocaleType, mergeLocales, type FUniver } from "@univerjs/presets";
import { UniverSheetsCorePreset } from "@univerjs/preset-sheets-core";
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
