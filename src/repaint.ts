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

let vpCache: { unitId: string; vp: any } | null = null;

/** 当前主 viewport 的真实像素滚动值；比 getScrollState 的整行/偏移更接近画布 */
export function getViewportScroll(): { x: number; y: number } | null {
  try {
    const a = (window as any).__SHEETX__?.api;
    const unitId = a?.getActiveWorkbook?.()?.getId?.();
    if (!unitId || !a?._injector) return null;
    if (!vpCache || vpCache.unitId !== unitId) {
      const rm = a._injector.get(IRenderManagerService);
      const render = rm?.getRenderUnitById?.(unitId);
      const vp = render?.scene?.getViewport?.("viewMain");
      vpCache = vp ? { unitId, vp } : null;
    }
    const vp = vpCache?.vp;
    if (!vp) return null;
    return { x: Number(vp.viewportScrollX ?? vp.scrollX ?? 0), y: Number(vp.viewportScrollY ?? vp.scrollY ?? 0) };
  } catch { return null; }
}
