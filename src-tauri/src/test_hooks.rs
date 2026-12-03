//! 自动化测试的入口（cargo feature `test-hooks`，正式包不开）。
//!
//! 打包后的桌面版用的是系统自带的 WebView（macOS 的 WKWebView），和开发时在浏览器里跑的页面不是一回事：
//! 有的接口在里面不存在，有的依赖打包后没人去启动。这些问题只有在真实的应用窗口里才看得出来，
//! 所以留一个让测试脚本进到真实窗口里跑的通道：
//!
//!   - 启动时如果设置了环境变量 `SHEETPI_TEST_SCRIPT`（一个 JS 文件的路径），就反复把脚本注入主窗口，
//!     直到脚本自己上报 `{"type":"started"}`（早于页面上下文的注入会随页面加载丢掉，所以要反复试）；
//!   - 脚本里用 `window.__TAURI_INTERNALS__.invoke("sheetpi_test_event", { payload })` 上报，
//!     每一条追加成 `SHEETPI_TEST_OUT` 指向的文件里的一行；
//!   - 上报 `{"type":"restart"}` 会重新开始注入（脚本让页面刷新之后还要接着跑）；
//!   - 主窗口会被改成“测试窗口”：置顶、几乎透明、鼠标穿透（原因见 make_test_window）。
//!
//! 没设 `SHEETPI_TEST_SCRIPT` 时什么都不做。正式构建不要带这个 feature。
use std::fs::OpenOptions;
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use tauri::Manager;

/// 最多等页面这么久（应用启动、恢复上次的标签都要时间）
const INJECT_TIMEOUT: Duration = Duration::from_secs(90);
const INJECT_INTERVAL: Duration = Duration::from_millis(400);

/// 脚本已经开始跑了（之后不再注入；它上报 restart 时清掉）
static STARTED: AtomicBool = AtomicBool::new(false);

/// 在 setup 里调用。没有 `SHEETPI_TEST_SCRIPT` 时直接返回
pub fn install(app: tauri::AppHandle) {
    let script_path = match std::env::var("SHEETPI_TEST_SCRIPT") {
        Ok(p) if !p.trim().is_empty() => p,
        _ => return,
    };
    let script = match std::fs::read_to_string(script_path.trim()) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[test-hooks] 读不到测试脚本：{e}");
            return;
        }
    };
    make_test_window(app.clone());
    std::thread::spawn(move || {
        let deadline = Instant::now() + INJECT_TIMEOUT;
        while Instant::now() < deadline && !STARTED.load(Ordering::SeqCst) {
            if let Some(webview) = app.get_webview_window("main") {
                let _ = webview.eval(&script);
            }
            std::thread::sleep(INJECT_INTERVAL);
        }
    });
}

/// 测试窗口的样子：固定大小、置顶、几乎透明、鼠标穿透。
///
/// 置顶是为了不被别的窗口挡住：被完全挡住时 WebView 把页面当成“看不见”，定时器被压到几乎不走，
/// 测试脚本会卡在第一个等待上（看起来像应用卡死）。透明和鼠标穿透是为了不打扰正在用这台电脑的人
/// （配合 `open -g` 启动，不抢焦点）。窗口改动必须在主线程做。
fn make_test_window(app: tauri::AppHandle) {
    // 透明度可以用环境变量改（排查“窗口要多不透明，系统才认为它露在外面”）
    let alpha = std::env::var("SHEETPI_TEST_WINDOW_ALPHA").ok().and_then(|v| v.trim().parse::<f64>().ok()).unwrap_or(0.02);
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(win) = handle.get_webview_window("main") else { return };
        let _ = win.set_size(tauri::LogicalSize::new(1100.0, 700.0));
        let _ = win.set_always_on_top(true);
        disable_hidden_page_throttling(&win);
        #[cfg(target_os = "macos")]
        {
            use objc2::msg_send;
            use objc2::runtime::AnyObject;
            if let Ok(raw) = win.ns_window() {
                let nswin = raw as *mut AnyObject;
                unsafe {
                    if alpha > 0.0 {
                        let _: () = msg_send![&*nswin, setAlphaValue: alpha];
                    }
                    let _: () = msg_send![&*nswin, setIgnoresMouseEvents: true];
                }
            }
        }
    });
}

/// 窗口被别的窗口挡住时，系统把页面当成“看不见”，WebKit 会把页面里的定时器压到几乎不走
/// （测试脚本卡在某个 setTimeout 上，CPU 却是 0）。测试包关掉这个限制：用的是 WebKit 的私有设置，
/// 系统版本不同可能没有这些方法——那就跳过，测试脚本自己要能看出页面是不是“看不见”。
///
/// 注意：这个限制只解决“窗口被挡住”。**启动方式很关键**：测试入口靠环境变量 `SHEETPI_TEST_SCRIPT` 启用，
/// 用 `open --env …` 启动时环境变量可能到不了进程（2026-11-30 在本机复现，原因没查明），`install()` 读不到
/// 脚本就静默返回，什么都不会发生。可靠的做法是直接执行主程序并显式传环境变量；
/// `audit-tools/probes/desktop_probe.py` 默认就这么做，并把 stderr 留档以便看到“读不到测试脚本”的提示。
/// 锁屏下探针也能跑（实测整套通过），只是定时器偏慢、断言偶发超时不好判读。
#[cfg(target_os = "macos")]
fn disable_hidden_page_throttling(win: &tauri::WebviewWindow) {
    use objc2::msg_send;
    use objc2::sel;
    let _ = win.with_webview(move |platform| unsafe {
        let webview = platform.inner() as *mut objc2::runtime::AnyObject; // WKWebView
        if webview.is_null() {
            return;
        }
        let config: *mut objc2::runtime::AnyObject = msg_send![&*webview, configuration];
        if config.is_null() {
            return;
        }
        let prefs: *mut objc2::runtime::AnyObject = msg_send![config, preferences];
        if prefs.is_null() {
            return;
        }
        macro_rules! turn_off {
            ($sel:ident) => {{
                let responds: bool = msg_send![prefs, respondsToSelector: sel!($sel:)];
                if responds {
                    let _: () = msg_send![prefs, $sel: false];
                }
            }};
        }
        turn_off!(_setHiddenPageDOMTimerThrottlingEnabled);
        turn_off!(_setHiddenPageDOMTimerThrottlingAutoIncreases);
        turn_off!(_setPageVisibilityBasedProcessSuppressionEnabled);
    });
}

/// 测试脚本的一条上报：写进 `SHEETPI_TEST_OUT`（一行一条）。
/// 返回它是不是“脚本已经开始跑了”
pub fn report(payload: &str) -> bool {
    let kind = serde_json::from_str::<serde_json::Value>(payload)
        .ok()
        .and_then(|v| v.get("type").and_then(|t| t.as_str()).map(str::to_string));
    match kind.as_deref() {
        Some("started") => STARTED.store(true, Ordering::SeqCst),
        Some("restart") => STARTED.store(false, Ordering::SeqCst),
        _ => {}
    }
    if let Ok(path) = std::env::var("SHEETPI_TEST_OUT") {
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(file, "{payload}");
        }
    }
    kind.as_deref() == Some("started")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_started_and_restart_messages_change_the_injection_state() {
        assert!(!report(r#"{"type":"result","ok":true}"#), "普通上报不算开始");
        assert!(!report("not json"), "不是 JSON 的不算开始");
        assert!(!report(r#"{"type":"restart"}"#), "restart 是重新开始注入，不算开始");
        assert!(report(r#"{"type":"started"}"#), "started 才算开始");
    }
}
