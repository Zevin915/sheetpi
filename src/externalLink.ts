import { invoke } from "@tauri-apps/api/core";

let installed = false;

function isTauri(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

function findLink(event: MouseEvent): HTMLAnchorElement | null {
  for (const target of event.composedPath()) {
    if (target instanceof HTMLAnchorElement && target.href) return target;
  }
  const element = event.target instanceof Element ? event.target.closest("a[href]") : null;
  return element instanceof HTMLAnchorElement ? element : null;
}

/**
 * 桌面壳里 target=_blank 的新窗口会被 WebView 静默吞掉，所以统一接管 http(s) 外链：
 * 桌面版交给 Rust 用系统浏览器打开，网页版退回 window.open。
 */
export function installExternalLinkHandler(): void {
  if (installed) return;
  installed = true;
  document.addEventListener(
    "click",
    (event) => {
      if (event.defaultPrevented || event.button !== 0) return;
      const link = findLink(event);
      if (!link) return;
      const href = link.href;
      if (!/^https?:\/\//i.test(href)) return;
      event.preventDefault();
      if (isTauri()) {
        invoke("sheetpi_open_external", { url: href }).catch((error) => {
          console.warn("open external link failed", error);
        });
      } else {
        window.open(href, "_blank", "noopener");
      }
    },
    true,
  );
}
