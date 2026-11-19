// 滚动停止后强制 Univer 画布重绘：解决滚动残影/横向脏线，点击后才消失的问题。
import { IRenderManagerService } from "@univerjs/engine-render";

export function forceUniverRepaint(api?: any) {
  try {
    const a = api ?? (window as any).__SHEETX__?.api;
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
    const a = api ?? (window as any).__SHEETX__?.api;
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
    const a = api ?? (window as any).__SHEETX__?.api;
    const unitId = a?.getActiveWorkbook?.()?.getId?.();
    if (!unitId || !a?._injector) return null;
    const rm = a._injector.get(IRenderManagerService);
    const render = rm?.getRenderUnitById?.(unitId);
    const vp = render?.scene?.getViewport?.("viewMain");
    if (!vp) return null;
    return { x: Number(vp.viewportScrollX ?? vp.scrollX ?? 0), y: Number(vp.viewportScrollY ?? vp.scrollY ?? 0) };
  } catch { return null; }
}
