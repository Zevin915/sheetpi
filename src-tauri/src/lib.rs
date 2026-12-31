mod assistant_api;
mod web_search;
mod native;
mod sparse;
#[cfg(feature = "test-hooks")]
mod test_hooks;

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{Emitter, Manager, State};

/// 关闭到托盘（2026-12-24）：前端把 uiPrefs.closeToTray 推过来（启动 + 每次变更）；true 时点 X 只隐藏窗口，
/// 助手本地 API 继续跑；托盘菜单「退出」才是真退出。默认 true 与前端默认一致（前端启动即推送覆盖）。
static CLOSE_TO_TRAY_ENABLED: AtomicBool = AtomicBool::new(true);

/// 关闭窗口前的握手状态。前端用 `sheetpi_close_guard(true)` 注册“关闭前检查”，
/// 之后窗口关闭 / 应用退出（Cmd+Q、菜单退出）都会被拦下来、改发 `sheetpi://close-requested` 事件给前端；
/// 前端处理完（保存/放弃）再调用 `sheetpi_confirm_close`：关窗口就 destroy，退出应用就 exit。
///
/// 状态机：
///   armed=false                → 什么都不拦（旧行为）
///   armed=true, allowed=false  → 拦下 CloseRequested / ExitRequested，发出事件
///   armed=true, allowed=true   → 这次放行（前端确认后）
/// 每次拦下请求都会记下“这次是关窗口还是退出”（exit_pending），确认时据此选择动作；
/// 注销（armed=false）会清掉 allowed 和 exit_pending。
#[derive(Default)]
struct CloseGuard {
    armed: Mutex<bool>,
    allowed: AtomicBool,
    /// 被拦下的这次请求是应用退出（而不是关窗口）
    exit_pending: AtomicBool,
}

/// 前端确认后要做的动作
#[derive(Debug, PartialEq, Eq)]
enum CloseAction {
    DestroyWindow,
    ExitApp,
}

impl CloseGuard {
    fn is_armed(&self) -> bool { *self.armed.lock().unwrap_or_else(|e| e.into_inner()) }

    fn set_armed(&self, armed: bool) {
        *self.armed.lock().unwrap_or_else(|e| e.into_inner()) = armed;
        if !armed {
            self.allowed.store(false, Ordering::SeqCst);
            self.exit_pending.store(false, Ordering::SeqCst);
        }
    }

    /// 前端已确认：这一次放行。
    fn allow(&self) { self.allowed.store(true, Ordering::SeqCst); }

    fn is_allowed(&self) -> bool { self.allowed.load(Ordering::SeqCst) }

    /// 记下这次拦下的是关窗口 / 退出应用。后到的请求覆盖先到的（用户先点了关窗口又按 Cmd+Q 等）。
    fn mark_request(&self, action: CloseAction) {
        self.exit_pending.store(action == CloseAction::ExitApp, Ordering::SeqCst);
    }

    /// 前端确认后该做什么：这次是退出请求就退出应用，否则销毁窗口。
    fn action(&self) -> CloseAction {
        if self.exit_pending.load(Ordering::SeqCst) { CloseAction::ExitApp } else { CloseAction::DestroyWindow }
    }
}

/// 关闭/退出请求要不要先交给前端处理：注册了关闭前检查、且这次还没被前端放行。
/// 托盘「打开 SheetPi」/ 左键单击：恢复主窗口（取消最小化、显示、置前）
#[cfg(target_os = "windows")]
fn restore_main_window(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn should_block_close(armed: bool, allowed: bool) -> bool { armed && !allowed }

/// 把关闭前检查交给前端（事件名与前端约定，见汇报）。
const CLOSE_EVENT: &str = "sheetpi://close-requested";

/// 注册/注销关闭前检查（前端有未保存内容要处理时传 true）。
#[tauri::command]
fn sheetpi_close_guard(armed: bool, guard: State<'_, CloseGuard>) { guard.set_armed(armed); }

/// 关闭按钮最小化到系统托盘（Ask 2026-12-24）：前端启动/每次变更时推送；仅 Windows 生效（macOS 保持标准关闭行为）
#[tauri::command]
fn sheetpi_set_close_to_tray(enabled: bool) {
    CLOSE_TO_TRAY_ENABLED.store(enabled, Ordering::Relaxed);
}

/// 前端处理完关闭前的事情（保存或明确放弃）：现在真正关窗或退出应用。
/// 关窗口用 destroy 而不是 close：绕过这次拦截，避免又收到一次 CloseRequested；
/// 退出应用用 app.exit(0)：会再走一次 ExitRequested，但此时 allowed 已置位，不会再被拦。
#[tauri::command]
fn sheetpi_confirm_close(app: tauri::AppHandle, window: tauri::Window, guard: State<'_, CloseGuard>) -> Result<(), String> {
    guard.allow();
    match guard.action() {
        CloseAction::ExitApp => { app.exit(0); Ok(()) }
        CloseAction::DestroyWindow => window.destroy().map_err(|e| e.to_string()),
    }
}

/// 系统交来的“用 SheetPi 打开这些文件”：访达的「打开方式」、双击关联文件、把文件拖到应用图标上。
/// macOS 把它们作为文件 URL 交给 RunEvent::Opened；Windows / Linux 放在启动参数里。
///
/// 路径一律先排队，再由前端来取（`sheetpi_take_open_paths`）：
///   - 应用已经在运行：发 `sheetpi://open-requested` 事件，前端收到后取走；
///   - 冷启动：事件发出时前端还没在听，路径留在队列里，等前端启动完成后自己来取一次。
/// 事件只做通知、不带路径；每条路径只经过队列一次，不会重复打开，也不会丢。
#[derive(Default)]
struct OpenQueue {
    pending: Mutex<Vec<String>>,
}

impl OpenQueue {
    fn push(&self, paths: impl IntoIterator<Item = String>) {
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).extend(paths);
    }

    /// 取走全部待打开的路径（清空队列）
    fn take(&self) -> Vec<String> {
        std::mem::take(&mut *self.pending.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

/// 事件名与前端约定（见 App.tsx 的 takeSystemOpenFiles）
const OPEN_EVENT: &str = "sheetpi://open-requested";

/// 文件 URL → 路径；别的协议不处理
fn file_paths_from_urls(urls: &[tauri::Url]) -> Vec<String> {
    urls.iter()
        .filter(|u| u.scheme() == "file")
        .filter_map(|u| match u.to_file_path() {
            Ok(path) => Some(path.to_string_lossy().into_owned()),
            Err(()) => None,
        })
        .collect()
}

/// 启动参数里是现有文件的那些（跳过开关之类的参数）。exists 抽成参数是为了能单测
fn file_paths_from_args<'a>(args: impl IntoIterator<Item = &'a str>, exists: impl Fn(&str) -> bool) -> Vec<String> {
    args.into_iter()
        .filter(|a| !a.starts_with('-') && exists(a))
        .map(|a| a.to_string())
        .collect()
}

/// 交来的路径排队，并通知前端
fn enqueue_open_paths(app: &tauri::AppHandle, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    app.state::<OpenQueue>().push(paths);
    if let Some(webview) = app.get_webview_window("main") {
        let _ = webview.emit(OPEN_EVENT, ());
    }
}

/// 前端取走系统交来的文件路径（取过即清空）
#[tauri::command]
fn sheetpi_take_open_paths(queue: State<'_, OpenQueue>) -> Vec<String> {
    queue.take()
}

/// 打开外部链接：桌面壳会把 target=_blank 的新窗口静默吞掉，前端改为调用这里交给系统浏览器。
/// 只接受 http / https。
#[tauri::command]
fn sheetpi_open_external(url: String) -> Result<(), String> {
    let parsed = tauri::Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!("unsupported url scheme: {}", parsed.scheme()));
    }
    // Windows：用官方 tauri-plugin-opener 的 open_url（依赖按 target 锁在 Cargo.toml 的
    // cfg(target_os = "windows") 段）。它内部走 ShellExecuteW，不经过 cmd.exe。
    // 旧写法 `cmd /C start "" <url>` 不安全：Rust 标准库的参数转义只保证 CreateProcess 层面
    // 的引号配对，不处理 cmd 的元字符 —— URL 不含空格时不会被加引号，`&`、`|` 会被 cmd
    // 当成命令分隔符（查询串带 `&` 的链接只打开一半，剩余片段作为新命令执行，构成注入面），
    // 且每次都会闪一下控制台窗口。macOS/Linux 维持原来的 spawn 行为不变。
    #[cfg(target_os = "windows")]
    let opened = tauri_plugin_opener::open_url(&url, None::<&str>).map_err(|e| e.to_string());
    #[cfg(target_os = "macos")]
    let opened = std::process::Command::new("open")
        .arg(&url)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string());
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let opened = std::process::Command::new("xdg-open")
        .arg(&url)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string());
    opened
}

/// 模型代理 URL 白名单：本地回环（Splash/LM Studio）；其余一律拒绝。
/// 这条通道是前端 → 原生 → 本地服务的直通代理，不校验的话会被当成访问任意地址的 SSRF 跳板。
fn validate_local_chat_url(url: &str) -> Result<String, String> {
    let parsed = tauri::Url::parse(url).map_err(|e| format!("URL 无效: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!("不支持的 URL 协议: {}", parsed.scheme()));
    }
    // url crate 对 IPv6 的 host_str 是带方括号的（"[::1]"）
    let host = parsed
        .host_str()
        .unwrap_or_default()
        .trim_matches(|c| c == '[' || c == ']')
        .to_ascii_lowercase();
    if !matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1") {
        return Err(format!("只允许访问本机地址，拒绝 {host}"));
    }
    Ok(parsed.to_string())
}

/// 本地模型的阻塞式请求。非 2xx 时把状态码和响应体（截断）作为错误返回；
/// 超时全部保持默认关闭——本地大模型一次生成可能要好几分钟。
fn local_chat_blocking(url: String, api_key: String, body: String) -> Result<String, String> {
    let url = validate_local_chat_url(&url)?;
    let agent = ureq::Agent::config_builder()
        // ureq 默认把非 2xx 变成不带响应体的 StatusCode 错误；关掉后自己读状态和体
        .http_status_as_error(false)
        .build()
        .new_agent();
    let mut req = agent.post(&url).header("Content-Type", "application/json");
    let key = api_key.trim();
    if !key.is_empty() {
        req = req.header("Authorization", format!("Bearer {key}"));
    }
    let mut res = req.send(body.into_bytes()).map_err(|e| format!("模型请求失败: {e}"))?;
    let status = res.status().as_u16();
    let text = res.body_mut().read_to_string().map_err(|e| format!("读取模型响应失败: {e}"))?;
    if !(200..300).contains(&status) {
        let head: String = text.chars().take(300).collect();
        return Err(format!("模型服务 HTTP {status}: {head}"));
    }
    Ok(text)
}

/// 本地 OpenAI 兼容服务（如 Splash）拒绝浏览器跨域（Origin tauri://localhost 会 403），
/// 桌面版由这里代发非流式 chat/completions（body 由前端构造，stream:false）。
#[tauri::command]
async fn sheetpi_local_chat(url: String, api_key: String, body: String) -> Result<String, String> {
    // ureq 是阻塞的：丢到专用阻塞线程池，不占 async 运行时
    tauri::async_runtime::spawn_blocking(move || local_chat_blocking(url, api_key, body))
        .await
        .map_err(|e| format!("模型请求任务调度失败: {e}"))?
}

/// 第二个实例传来的参数里只挑表格文件（argv[0] 是可执行文件本身，由调用方跳过）
fn sheet_file_paths_from_args<'a>(args: impl IntoIterator<Item = &'a str>, exists: impl Fn(&str) -> bool) -> Vec<String> {
    file_paths_from_args(args, exists)
        .into_iter()
        .filter(|p| {
            let lower = p.to_lowercase();
            lower.ends_with(".xlsx") || lower.ends_with(".csv")
        })
        .collect()
}

/// 测试脚本上报一条结果。只有带 `test-hooks` feature 的测试包会处理，正式包里什么都不做
#[tauri::command]
fn sheetpi_test_event(payload: String) {
    #[cfg(feature = "test-hooks")]
    test_hooks::report(&payload);
    #[cfg(not(feature = "test-hooks"))]
    let _ = payload;
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // 单实例插件要最先注册（官方要求），否则第二个进程可能在它初始化前就跑起来
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // 已有实例在跑：第二个进程把启动参数交过来，把其中的表格文件排进队列并通知前端
            let paths = sheet_file_paths_from_args(argv.iter().skip(1).map(String::as_str), |a| Path::new(a).is_file());
            enqueue_open_paths(app, paths);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(native::NativeCache::default())
        .manage(sparse::SparseCache::default())
        .manage(CloseGuard::default())
        .manage(OpenQueue::default())
        .manage(assistant_api::AssistantApiState::default())
        .invoke_handler(tauri::generate_handler![
            web_search::sheetpi_web_search,
            web_search::sheetpi_read_url,
            native::native_xlsx_info,
            native::native_xlsx_query,
            native::native_open,
            native::native_page,
            native::native_summary,
            sparse::sparse_open,
            sparse::sparse_range,
            sparse::sparse_save,
            sheetpi_close_guard,
            sheetpi_confirm_close,
            sheetpi_set_close_to_tray,
            sheetpi_take_open_paths,
            sheetpi_open_external,
            sheetpi_local_chat,
            sheetpi_test_event,
            assistant_api::sheetpi_assistant_api_status,
            assistant_api::sheetpi_assistant_api_respond,
            assistant_api::sheetpi_assistant_api_info
        ])
        .setup(|app| {
            // 冷启动时参数里带着文件（Windows / Linux 的文件关联；macOS 走的是下面的 RunEvent::Opened）
            let args: Vec<String> = std::env::args().skip(1).collect();
            let paths = file_paths_from_args(args.iter().map(String::as_str), |a| Path::new(a).is_file());
            enqueue_open_paths(app.handle(), paths);
            // 上次异常退出留下的稀疏解压目录：后台清理，不拖慢启动
            std::thread::spawn(sparse::cleanup_stale);
            // 助手本地 API（127.0.0.1 回环）：随 app 起服务，起不来只降级不崩（见 assistant_api.rs）
            assistant_api::start(app.handle().clone());
            fit_main_window(app);
            // 系统托盘（Ask 2026-12-24，仅 Windows）：左键恢复窗口；右键菜单 打开 SheetPi / 退出（唯一真退出入口，仍走未保存握手）
            #[cfg(target_os = "windows")]
            {
                use tauri::menu::{MenuBuilder, MenuItemBuilder};
                use tauri::tray::TrayIconBuilder;
                let open_item = MenuItemBuilder::with_id("sheetpi-tray-open", "打开 SheetPi").build(app)?;
                let quit_item = MenuItemBuilder::with_id("sheetpi-tray-quit", "退出").build(app)?;
                let menu = MenuBuilder::new(app).items(&[&open_item, &quit_item]).build()?;
                let icon = app.default_window_icon().cloned().ok_or("缺窗口图标，无法创建托盘")?;
                let tray = TrayIconBuilder::with_id("sheetpi-main-tray")
                    .icon(icon)
                    .tooltip("SheetPi")
                    .menu(&menu)
                    .show_menu_on_left_click(false)
                    .on_tray_icon_event(|tray, event| {
                        if let tauri::tray::TrayIconEvent::Click {
                            button: tauri::tray::MouseButton::Left,
                            button_state: tauri::tray::MouseButtonState::Up,
                            ..
                        } = event
                        {
                            restore_main_window(tray.app_handle());
                        }
                    })
                    .on_menu_event(|app, event| match event.id().as_ref() {
                        "sheetpi-tray-open" => restore_main_window(app),
                        "sheetpi-tray-quit" => app.exit(0),
                        _ => {}
                    })
                    .build(app)?;
                // TrayIcon 被 drop 会移除托盘：交给 app 管理，进程生命周期内常驻
                app.manage(tray);
            }
            // 测试包：把测试脚本注入主窗口（没设环境变量时什么都不做）
            #[cfg(feature = "test-hooks")]
            test_hooks::install(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // 关闭到托盘（Ask 2026-12-24，仅 Windows）：点 X 只隐藏窗口，真退出走托盘菜单「退出」；
                // 隐藏不碰 CloseGuard 握手状态，窗口状态原样保留，托盘「打开」恢复
                if cfg!(target_os = "windows") && CLOSE_TO_TRAY_ENABLED.load(Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = window.hide();
                    return;
                }
                let guard = window.state::<CloseGuard>();
                if should_block_close(guard.is_armed(), guard.is_allowed()) {
                    // 这次是关窗口（不是退出应用）：前端确认后要 destroy
                    guard.mark_request(CloseAction::DestroyWindow);
                    api.prevent_close();
                    let _ = window.emit(CLOSE_EVENT, ());
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");
    // 正常退出：丢掉稀疏缓存，各书的 Drop 会删掉自己的解压目录
    //（macOS 上事件循环结束后直接退出进程，托管状态不会被析构，所以要在这里显式清）
    app.run(|app_handle, event| match event {
        // Cmd+Q / 菜单退出 / 最后一个窗口关闭后的自动退出：和关窗口走同一套握手
        tauri::RunEvent::ExitRequested { api, .. } => {
            let guard = app_handle.state::<CloseGuard>();
            if should_block_close(guard.is_armed(), guard.is_allowed()) {
                guard.mark_request(CloseAction::ExitApp);
                api.prevent_exit();
                if let Some(webview) = app_handle.get_webview_window("main") {
                    let _ = webview.emit(CLOSE_EVENT, ());
                }
            }
        }
        // 应用已经在运行时又交来文件（访达「打开方式」/ 双击 / 拖到图标上）
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Opened { urls } => enqueue_open_paths(app_handle, file_paths_from_urls(&urls)),
        tauri::RunEvent::Exit => sparse::release_all(app_handle),
        _ => {}
    });
}

/// 默认窗口放不进这块屏幕时要最大化。屏幕四周要留给系统的东西，否则窗口会被菜单栏 / 程序坞 / 任务栏挡住一截：
/// 左右各留一点；上面是菜单栏（约 25）加窗口标题栏（约 28），下面是程序坞（约 70）或任务栏（约 48）。
/// 窗口居中显示，所以上下留白各要够放这些，合计约 168。两个值都是逻辑像素（系统缩放 125% / 150% 时自动换算）。
const SCREEN_MARGIN_X: f64 = 40.0;
const SCREEN_MARGIN_Y: f64 = 168.0;

/// (屏幕宽, 屏幕高)、(窗口宽, 窗口高) 都是逻辑像素
fn should_maximize(screen: (f64, f64), window: (f64, f64)) -> bool {
    screen.0 < window.0 + SCREEN_MARGIN_X || screen.1 < window.1 + SCREEN_MARGIN_Y
}

/// 最大化之前先把窗口安排成一个“取消最大化后也完整落在屏幕里”的样子：大小缩到屏幕以内，横向贴着左边缘，纵向居中。
/// 返回 ((x, y), (宽, 高))，都是逻辑像素
fn placement_within_screen(screen: (f64, f64), window: (f64, f64)) -> ((f64, f64), (f64, f64)) {
    let size = (
        window.0.min(screen.0 - SCREEN_MARGIN_X).max(1.0),
        window.1.min(screen.1 - SCREEN_MARGIN_Y).max(1.0),
    );
    let position = (0.0, ((screen.1 - size.1) / 2.0).max(0.0));
    (position, size)
}

/// 启动时让主窗口适配屏幕。窗口先按配置建好但不显示（tauri.conf.json 里 visible=false），等这里安排完再显示，
/// 免得先闪一下再跳位：
///   - 默认大小放得下：居中显示；
///   - 放不下（比如 1366×768 的笔记本）：先缩到屏幕以内、贴到屏幕左边缘，再最大化。
/// 不能直接对“比屏幕还宽”的窗口调用最大化：它只改大小和纵向位置，横向偏移会原样留下（实测窗口左边被切掉 40 像素）。
/// 用户之后照常可以拖拽缩放。
fn fit_main_window(app: &tauri::App) {
    let Some(win) = app.get_webview_window("main") else { return };
    // 0.2.1（追加范围）：Windows 端也把原生标题栏并进页签行——去掉原生边框，页签行右上角用前端自绘三钮。
    // 这里不能写进 tauri.conf.json 的 decorations:false：那份配置 macOS 也生效，会把红绿灯一起去掉；
    // macOS 走 titleBarStyle Overlay（红绿灯浮在页签行左侧），Windows 端运行时单独去边框。
    // 窗口此刻还不可见（visible=false），show 之前改完不闪边框。边缘 resize 由 tao 的 WM_NCHITTEST 自带。
    #[cfg(target_os = "windows")]
    let _ = win.set_decorations(false);
    let want = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .map(|w| (w.width, w.height))
        .unwrap_or((1360.0, 880.0));
    let screen = win.current_monitor().ok().flatten().map(|monitor| {
        let size = monitor.size().to_logical::<f64>(monitor.scale_factor());
        (size.width, size.height)
    });
    match screen {
        Some(screen) if should_maximize(screen, want) => {
            let (position, size) = placement_within_screen(screen, want);
            let _ = win.set_size(tauri::LogicalSize::new(size.0, size.1));
            let _ = win.set_position(tauri::LogicalPosition::new(position.0, position.1));
            let _ = win.maximize();
        }
        Some(_) => {
            let _ = win.center();
        }
        // 读不到屏幕信息（极少见）：保持配置里的样子
        None => {}
    }
    let _ = win.show();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn small_screens_maximize_and_big_ones_keep_the_default_window() {
        let win = (1360.0, 880.0);
        // 13 / 14 英寸笔记本（1470×956、1512×982）、1366×768：扣掉菜单栏和程序坞放不下
        assert!(should_maximize((1470.0, 956.0), win));
        assert!(should_maximize((1512.0, 982.0), win));
        assert!(should_maximize((1366.0, 768.0), win));
        // 16 英寸（1728×1117）、1080p、外接大屏：放得下，保持默认大小
        assert!(!should_maximize((1728.0, 1117.0), win));
        assert!(!should_maximize((1920.0, 1080.0), win));
        assert!(!should_maximize((2560.0, 1440.0), win));
    }

    #[test]
    fn decision_uses_logical_pixels_so_display_scaling_is_already_handled() {
        // 同一块 2880×1800 的屏：缩放 200% 时逻辑尺寸是 1440×900（放不下），缩放 100% 时是 2880×1800（放得下）。
        // 这里只管拿到的逻辑尺寸，换算由系统完成
        let win = (1360.0, 880.0);
        assert!(should_maximize((1440.0, 900.0), win));
        assert!(!should_maximize((2880.0, 1800.0), win));
    }

    #[test]
    fn before_maximizing_the_window_is_shrunk_to_fit_and_parked_on_the_left_edge() {
        // 13 英寸 MacBook Air 调成“看起来像 1280×832”：默认的 1360×880 比屏幕还大
        let ((x, y), (w, h)) = placement_within_screen((1280.0, 832.0), (1360.0, 880.0));
        assert_eq!((x, w), (0.0, 1240.0), "横向不超过屏幕（扣掉左右留白），并且贴着左边缘");
        assert_eq!((y, h), (84.0, 664.0), "纵向居中，上下都不压到菜单栏和程序坞");
        // 更小的屏幕：仍然完整落在屏幕里
        let ((x, y), (w, h)) = placement_within_screen((1024.0, 700.0), (1360.0, 880.0));
        assert!(x >= 0.0 && x + w <= 1024.0 && y >= 0.0 && y + h <= 700.0, "({x}, {y}) {w}×{h}");
    }

    #[test]
    fn close_is_only_blocked_after_the_frontend_registers() {
        // 没有前端介入：直接关；前端确认过：放行
        assert!(!should_block_close(false, false));
        assert!(!should_block_close(false, true));
        assert!(!should_block_close(true, true));
        assert!(should_block_close(true, false));

        let g = CloseGuard::default();
        assert!(!should_block_close(g.is_armed(), g.is_allowed()), "默认不拦");
        g.set_armed(true);
        assert!(should_block_close(g.is_armed(), g.is_allowed()), "注册后拦一次");
        g.allow();
        assert!(!should_block_close(g.is_armed(), g.is_allowed()), "确认后放行");
        // 注销再注册：旧的放行标记不能带到下一次
        g.set_armed(false);
        assert!(!g.is_allowed());
        g.set_armed(true);
        assert!(should_block_close(g.is_armed(), g.is_allowed()));
    }

    #[test]
    fn window_close_and_app_exit_share_one_handshake() {
        let g = CloseGuard::default();
        // 没注册：两种请求都直接放行，动作不重要
        assert!(!should_block_close(g.is_armed(), g.is_allowed()));
        g.mark_request(CloseAction::ExitApp);
        assert!(!should_block_close(g.is_armed(), g.is_allowed()));

        // 注册后：关窗口 → 拦下，确认后销毁窗口
        g.set_armed(true);
        g.mark_request(CloseAction::DestroyWindow);
        assert!(should_block_close(g.is_armed(), g.is_allowed()));
        assert_eq!(g.action(), CloseAction::DestroyWindow);
        g.allow();
        assert!(!should_block_close(g.is_armed(), g.is_allowed()), "确认后不再拦");
        // 关窗口后应用自动退出会再发一次 ExitRequested：已经放行过，不能再拦
        assert!(!should_block_close(g.is_armed(), g.is_allowed()), "后续 ExitRequested 要放行");

        // 用户取消了退出（前端什么都没做）：注销再注册就是新一轮，退出请求重新拦下
        g.set_armed(false);
        g.set_armed(true);
        g.mark_request(CloseAction::ExitApp);
        assert!(should_block_close(g.is_armed(), g.is_allowed()));
        assert_eq!(g.action(), CloseAction::ExitApp);
        g.allow();
        // app.exit(0) 触发的第二次 ExitRequested：allowed 已置位，直接放行
        assert!(!should_block_close(g.is_armed(), g.is_allowed()));

        // 先按 Cmd+Q 又改点关窗口：以后到的请求为准
        g.set_armed(false);
        g.set_armed(true);
        g.mark_request(CloseAction::ExitApp);
        g.mark_request(CloseAction::DestroyWindow);
        assert_eq!(g.action(), CloseAction::DestroyWindow, "后到的关窗口请求覆盖退出意图");
        // 注销：清掉放行标记和挂起的退出意图，并且不再拦
        g.allow();
        g.set_armed(false);
        assert!(!g.is_allowed());
        assert_eq!(g.action(), CloseAction::DestroyWindow, "注销后挂起的退出意图要清掉");
        assert!(!should_block_close(g.is_armed(), g.is_allowed()));
    }

    #[test]
    fn capability_scope_covers_every_path_atomic_save_writes() {
        use glob::{MatchOptions, Pattern};

        let raw = std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/capabilities/default.json"
        ))
        .unwrap();
        let cap: serde_json::Value = serde_json::from_str(&raw).unwrap();
        let mut patterns = Vec::new();
        for permission in cap["permissions"].as_array().unwrap() {
            if permission["identifier"] != "fs:scope" {
                continue;
            }
            for allow in permission["allow"].as_array().unwrap() {
                let path = allow.as_str().or_else(|| allow["path"].as_str()).unwrap();
                patterns.push(Pattern::new(path).unwrap());
            }
        }
        // 与 tauri::fs::Scope 相同的匹配参数
        let options = MatchOptions {
            require_literal_separator: true,
            require_literal_leading_dot: true,
            case_sensitive: true,
        };
        let allowed = |path: &str| {
            patterns
                .iter()
                .any(|p| p.matches_path_with(std::path::Path::new(path), options))
        };

        // writeFileRef / exportCsvFile 的真实写入路径：目标文件 + 同目录临时文件
        for path in [
            "/Users/hz/Desktop/预算 表.xlsx",
            "/Users/hz/Desktop/预算 表.xlsx.sheetpi.tmp",
            "/private/tmp/out.csv",
            "/private/tmp/out.csv.sheetpi.tmp",
            "/Users/hz/Library/Mobile Documents/com~apple~CloudDocs/季度/Book.XLSX.sheetpi.tmp",
        ] {
            assert!(allowed(path), "保存路径被作用域挡住：{path}");
        }
        // 作用域只该覆盖表格文件，不能顺带放开任意文件
        assert!(!allowed("/Users/hz/Desktop/notes.txt"));
    }

    #[test]
    fn re_registering_during_handling_keeps_the_pending_intent() {
        // 前端处理事件时可能又会调 sheetpi_close_guard(true)：不能把“退出”意图冲成“关窗口”
        let g = CloseGuard::default();
        g.set_armed(true);
        g.mark_request(CloseAction::ExitApp);
        g.set_armed(true);
        assert_eq!(g.action(), CloseAction::ExitApp);
        // 但显式注销会清掉
        g.set_armed(false);
        assert_eq!(g.action(), CloseAction::DestroyWindow);
    }

    #[test]
    fn only_file_urls_become_paths() {
        // 带空格和中文名的路径：经 URL 编码再解回来，要和原来一字不差
        let file = std::env::temp_dir().join("sheetpi open with 测试.xlsx");
        let urls = vec![
            tauri::Url::from_file_path(&file).unwrap(),
            tauri::Url::parse("https://example.com/a.xlsx").unwrap(),
            tauri::Url::parse("sheetpi://open-requested").unwrap(),
        ];
        assert_eq!(file_paths_from_urls(&urls), vec![file.to_string_lossy().into_owned()]);
        assert!(file_paths_from_urls(&[]).is_empty());
    }

    #[test]
    fn startup_arguments_only_count_when_they_are_existing_files() {
        let files = ["/tmp/a.xlsx", "/tmp/b.csv"];
        let exists = |p: &str| files.contains(&p);
        let args = ["/tmp/a.xlsx", "--verbose", "/tmp/missing.xlsx", "/tmp/b.csv"];
        assert_eq!(file_paths_from_args(args, exists), vec!["/tmp/a.xlsx", "/tmp/b.csv"]);
        // 开关参数即使碰巧同名也不算
        assert!(file_paths_from_args(["--reset", "-v"], |_| true).is_empty());
    }

    #[test]
    fn queued_paths_are_handed_out_exactly_once() {
        let q = OpenQueue::default();
        assert!(q.take().is_empty(), "冷启动时前端先来取一次：没有就什么都不打开");
        q.push(["/tmp/a.xlsx".to_string()]);
        q.push(["/tmp/b.csv".to_string()]);
        assert_eq!(q.take(), vec!["/tmp/a.xlsx", "/tmp/b.csv"], "先交来的先打开");
        assert!(q.take().is_empty(), "取过之后不能再给一遍，否则会重复打开");
    }
}
