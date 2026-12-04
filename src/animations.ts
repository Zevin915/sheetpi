import { t } from "./i18n";
/** 参数化动画浮层：AI 只生成参数，宿主用 canvas 渲染（不执行任意代码）。 */
export type AnimKind = "sine" | "ellipse" | "orbit";

export interface AnimSpec {
  id: string;
  title: string;
  kind: AnimKind;
  params: Record<string, any>;
  anchor: { col: number; row: number; width: number; height: number };
  sheetId?: string;
}

export function createAnim(
  kind: AnimKind,
  title: string,
  params: Record<string, any>,
  anchor: { col: number; row: number; width: number; height: number },
  sheetId?: string,
): AnimSpec {
  return {
    id: `anim-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    title: title || t("animations.title"),
    kind: ["sine", "ellipse", "orbit"].includes(kind) ? kind : "sine",
    params: params ?? {},
    anchor: {
      col: Math.max(0, Number(anchor.col ?? 8)),
      row: Math.max(0, Number(anchor.row ?? 2)),
      width: Math.max(240, Math.min(1200, Number(anchor.width ?? 520))),
      height: Math.max(180, Math.min(900, Number(anchor.height ?? 320))),
    },
    sheetId,
  };
}
