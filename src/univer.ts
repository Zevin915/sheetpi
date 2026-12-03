// Univer 初始化：开源 core + filter 预设，中文界面（仅桌面 Web）
import { createUniver, LocaleType, mergeLocales, type FUniver } from "@univerjs/presets";
import { UniverSheetsCorePreset } from "@univerjs/preset-sheets-core";
import zhCNCore from "@univerjs/preset-sheets-core/locales/zh-CN";
import { UniverSheetsFilterPreset } from "@univerjs/preset-sheets-filter";
import zhCNFilter from "@univerjs/preset-sheets-filter/locales/zh-CN";
import "@univerjs/preset-sheets-core/lib/index.css";
import "@univerjs/preset-sheets-filter/lib/index.css";
import { registerSheetPiFormulas } from "./customFormulas";

let univerAPI: FUniver | null = null;

export function initUniver(container: HTMLElement): FUniver {
  if (univerAPI) return univerAPI;
  const { univerAPI: api } = createUniver({
    locale: LocaleType.ZH_CN,
    locales: {
      [LocaleType.ZH_CN]: mergeLocales(zhCNCore, zhCNFilter),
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
