// 滚动停止后强制 Univer 画布重绘：解决滚动残影/横向脏线，点击后才消失的问题。
import { IRenderManagerService } from "@univerjs/engine-render";

export function forceUniverRepaint(api?: any) {
  try {
    const a = api ?? (window as any).__SHEETPI__?.api;
    const wb = a?.getActiveWorkbook?.();
    const unitId = wb?.getId?.();
    const injector = a?._injector;
    if (!unitId || !injector) return { unitId, injector: !!injector };
    const rm = injector.get(IRenderManagerService);
    const render = rm?.getRenderUnitById?.(unitId);
    if (!render) return { unitId, render: false };
    render.mainComponent?.makeDirty?.(true);
    render.scene?.makeDirty?.(true);
    render.scene?.makeDirtyForScrolling?.();
    void render.scene?.requestRender?.();
    return { unitId, render: true, main: !!render.mainComponent, scene: !!render.scene };
  } catch (e) { return { error: String(e) }; }
}

export function viewportScrollDebug(api?: any) {
  try {
    const a = api ?? (window as any).__SHEETPI__?.api;
    const wb = a?.getActiveWorkbook?.();
    const unitId = wb?.getId?.();
    const rm = a?._injector?.get(IRenderManagerService);
    const render = rm?.getRenderUnitById?.(unitId);
    const vps = render?.scene?.getViewports?.() ?? [];
    return {
      unitId,
      vps: vps.map((v: any) => ({
        key: v.key ?? v._viewportKey,
        scrollX: v.scrollX, scrollY: v.scrollY,
        vsx: v.viewportScrollX, vsy: v.viewportScrollY,
        left: v.left, top: v.top, width: v.width, height: v.height,
      })),
      main: render?.scene?.getViewport?.("viewMain") ? {
        scrollX: render.scene.getViewport("viewMain")!.scrollX,
        scrollY: render.scene.getViewport("viewMain")!.scrollY,
        vsx: render.scene.getViewport("viewMain")!.viewportScrollX,
        vsy: render.scene.getViewport("viewMain")!.viewportScrollY,
      } : null,
    };
  } catch (e) { return { error: String(e) }; }
}

/**
 * 当前主 viewport 的真实像素滚动值。
 * 不要缓存 viewport 对象：同一 canvas 反复 createWorkbook 时对象可能被替换，
 * 缓存会让稀疏窗口一直读到旧的 scroll=0。每 300ms 重新取一次成本很低。
 */
export function getViewportScroll(api?: any): { x: number; y: number } | null {
  try {
    const a = api ?? (window as any).__SHEETPI__?.api;
    const unitId = a?.getActiveWorkbook?.()?.getId?.();
    if (!unitId || !a?._injector) return null;
    const rm = a._injector.get(IRenderManagerService);
    const render = rm?.getRenderUnitById?.(unitId);
    const vp = render?.scene?.getViewport?.("viewMain");
    if (!vp) return null;
    return { x: Number(vp.viewportScrollX ?? vp.scrollX ?? 0), y: Number(vp.viewportScrollY ?? vp.scrollY ?? 0) };
  } catch { return null; }
}

/** 当前工作表的缩放比例（0.4–2.5）。图表 / 图片图层按它整体缩放：滚动值是按 100% 记的像素，不随缩放变 */
export function getSheetZoom(api?: any): number {
  try {
    const a = api ?? (window as any).__SHEETPI__?.api;
    const z = Number(a?.getActiveWorkbook?.()?.getActiveSheet?.()?.getZoom?.() ?? 1);
    return Number.isFinite(z) && z > 0 ? z : 1;
  } catch { return 1; }
}

/** 把主 viewport 滚到指定的像素位置（和 getViewportScroll 相对）。设不上返回 false */
export function setViewportScroll(api: any, x: number, y: number): boolean {
  try {
    const wb = api?.getActiveWorkbook?.();
    const rm = api?._injector?.get?.(IRenderManagerService);
    const render = rm?.getRenderUnitById?.(wb?.getId?.());
    const vp = render?.scene?.getViewport?.("viewMain");
    if (!vp?.scrollToViewportPos) return false;
    vp.scrollToViewportPos({ viewportScrollX: x, viewportScrollY: y });
    forceUniverRepaint(api);
    return true;
  } catch { return false; }
}
