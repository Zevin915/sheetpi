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
