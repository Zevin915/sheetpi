/**
 * Tauri 默认接管文件拖放，HTML5 的 drop 事件收不到。这里改听 WebView 的 drag-drop，
 * 把 .xlsx / .csv 路径通过 `sheetpi:open-paths` 事件交给前端打开。
 */
export function installDesktopFileDrop(): () => void {
  if (!("__TAURI_INTERNALS__" in window)) return () => {};

  let disposed = false;
  let unlisten: (() => void) | undefined;

  import("@tauri-apps/api/webview")
    .then(async ({ getCurrentWebview }) => {
      if (disposed) return;
      const stop = await getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type !== "drop") return;
        const paths = event.payload.paths.filter((path) => /\.(xlsx|csv)$/i.test(path));
        if (paths.length) {
          window.dispatchEvent(new CustomEvent("sheetpi:open-paths", { detail: paths }));
        }
      });
      if (disposed) stop();
      else unlisten = stop;
    })
    .catch((error) => {
      console.warn("desktop file drop unavailable", error);
    });

  return () => {
    disposed = true;
    unlisten?.();
    unlisten = undefined;
  };
}
