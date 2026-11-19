mod native;
mod sparse;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(native::NativeCache::default())
        .manage(sparse::SparseCache::default())
        .invoke_handler(tauri::generate_handler![
            native::native_xlsx_info,
            native::native_xlsx_query,
            native::native_open,
            native::native_page,
            native::native_summary,
            sparse::sparse_open,
            sparse::sparse_range,
            sparse::sparse_save
        ])
        .on_window_event(|window, event| {
            // 关闭窗口前给前端机会完成最后一次自动保存（前端同步 XHR 风格的写文件在 beforeunload 里不可靠，
            // 这里用 WebviewEvent::Destroyed 之前的 CloseRequested 挂起：前端 preventClose 后自行保存再 destroy）
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // Tauri 2 的 Window 不再直接提供 eval；取关联 Webview
                if let Some(webview) = window.webviews().first() {
                    let _ = webview.eval("window.__sheetxOnClose?.()");
                }
                // 前端若标记了未保存且启用了自动保存，会异步写盘后调 destroy；这里不阻止关闭，
                // 仅给 100ms 内的同步保存机会（写文件是 Tauri IPC，异步的，故主要依赖前端 15s 自动保存 + 崩溃备份兜底）
                std::thread::sleep(std::time::Duration::from_millis(100));
                let _ = api; // 不调用 api.prevent_close()
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
