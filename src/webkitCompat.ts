/**
 * WebKit（Safari / WKWebView）会把“用 SVG 图片当图案填充过的画布”标记为跨源污染：
 * 之后 canvas.getImageData / toDataURL 一律抛 SecurityError: The operation is insecure.
 *
 * Univer 的受保护区域底纹就是一张 4×4 的 SVG 斜线图（sheets-ui 的 protect-background-img），
 * 用 createPattern 铺满后，整张表格主画布被污染，AI 的 screenshot 工具因此导不出图。
 * 这份表只要有受保护区域（哪怕不在当前视野里）就会触发；之前在 Chrome 里不污染，所以网页版看起来正常。
 *
 * 处理：在 Univer 建图之前，把这张 SVG 的 src 换成同尺寸、同像素的 PNG。图案看起来一模一样，
 * 但 WebKit 不再污染画布。只匹配这一张图，其他图片不受影响。
 */
const PROTECT_HATCH_SVG_PREFIX = "PHN2ZyB3aWR0aD0iNCIgaGVpZ2h0PSI0IiB2aWV3Qm94PSIwIDAgNCA0";
// 由上面那张 4×4 SVG 原样栅格化得到的 PNG（#D6D8D9 斜线 + 透明底）
const PROTECT_HATCH_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAANElEQVR4AUyJwQkAIAwDa3YpWBxC3MwlxYfLSEoLzSt3h3Pflhg/hqkLhyYTjAnWdaEC4wcAAP//6Oc+sQAAAAZJREFUAwC4SBJZem5I4AAAAABJRU5ErkJggg==";

let installed = false;

export function installWebkitSvgPatternCompat(): void {
  if (installed || typeof HTMLImageElement === "undefined") return;
  installed = true;
  const desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
  if (!desc?.set) return;
  Object.defineProperty(HTMLImageElement.prototype, "src", {
    configurable: true,
    get: desc.get,
    set(value: string) {
      if (typeof value === "string" && value.includes(PROTECT_HATCH_SVG_PREFIX)) value = PROTECT_HATCH_PNG;
      desc.set!.call(this, value);
    },
  });
}
