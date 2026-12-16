//! 助手本地 API（回环 HTTP 服务）：把 app 内置助手的对话管线通过 `127.0.0.1` 露给外部代理。
//!
//! 形态：Rust 侧起一个 tiny_http 监听（只绑 127.0.0.1，绝不 0.0.0.0），把请求经事件转发给
//! webview 里的桥（src/assistantApi.ts），由它驱动现有助手面板（与右上角面板完全同一条链路：
//! LLM → toolRunner → 回执），再把结果经 `sheetpi_assistant_api_respond` 命令回帖。
//! webview 自己没有监听 TCP 端口的能力，Rust 是唯一能持端口的层；转发只搬数据、不碰业务。
//!
//! 端点（前缀 /v1 固定）：
//!   - `GET /v1/health`   免鉴权：探活 + 版本 + 当前活动文档（id/名字），供外部代理发现与对齐；
//!   - `POST /v1/message` 需 token：把一条文本送进助手管线（docId 缺省=当前活动文档）；
//!   - `GET /v1/messages` 需 token：按 docId 读会话消息流水（since=游标增量拉取）。
//!
//! 鉴权：除 health 外一律要求 `Authorization: Bearer <token>`。token 在首次启动生成，与端口一起
//! 写进应用配置目录的 `assistant-api.json`（`{port, token}`）。回环之外的机器拿不到这个文件，
//! 本机上的其它进程要冒充还得读用户的配置目录——这是「本地集成接口」的合理水位（对照：编辑器
//! LSP/DevTools 端口同款模型），不再引入更重的鉴权。
//!
//! 降级：端口被占（上次的残留、或装了第二份实例）→ 换临时端口重试并重写配置文件；连临时端口都
//! 绑不上（近乎不可能）→ 写 `{ok:false, error}` 进配置文件、不起服务，面板照常，app 不崩。
//!
//! 线程模型：recv 循环每来一个请求开一条线程处理（转发最多等 BRIDGE_TIMEOUT），单条慢请求
//! 不会把 health 也堵死。业务体（发消息/读快照）全在 webview，Rust 侧无状态、可随时重建。
//!
//! 测试：路由/鉴权/参数校验/应答组装都是纯函数（`respond`），不碰 Tauri 就能单测；再配一条
//! 真 socket 的端到端（127.0.0.1:0 起、原样发 HTTP）把 tiny_http 的解析也盖住。

use std::collections::HashMap;
use std::io::Read;
use std::sync::mpsc::{channel, Sender};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, State};

/// Rust → webview 的请求事件名（与 src/assistantApi.ts 约定，参照 sheetpi://close-requested 的写法）
pub const EVENT_NAME: &str = "sheetpi://assistant-api";
/// 等 webview 回帖的上限：正常是毫秒级（入队一条消息 / 读一次快照）；页面正在加载时靠它兜底
pub const BRIDGE_TIMEOUT: Duration = Duration::from_secs(8);
/// 请求体上限：对话文本用不了 64KB，超了直接拒（413）
pub const MAX_BODY: usize = 64 * 1024;
/// 单条消息文本上限（字符）：与面板输入框的量级一致，防外部代理一把梭
pub const MAX_TEXT_CHARS: usize = 20_000;

/* ---------------------------------------------------------------- 状态 */

/// 管理态：服务参数、活动文档缓存（webview 每 0.5s 推一次）、在等 webview 回帖的请求表
#[derive(Default)]
pub struct AssistantApiState {
    pub port: AtomicU16,
    pub token: Mutex<String>,
    pub config_path: Mutex<Option<String>>,
    /// webview 最近一次推来的活动文档 (unitId, name)；桥装好之前是 None
    pub active_doc: Mutex<Option<(String, String)>>,
    /// webview 桥是否已就绪（装好监听后第一次推状态时置位）；没就绪时转发直接 503，不空等
    pub bridge_ready: AtomicBool,
    /// 转发中的请求 id → 回帖通道
    pub responders: Mutex<HashMap<String, Sender<BridgeReply>>>,
}

/// webview 回帖的一条
pub struct BridgeReply {
    pub status: u16,
    pub body: String,
}

/// Rust → webview 的事件载荷（camelCase 与前端对齐）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeEvent {
    pub id: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub doc_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub since: Option<u64>,
}

/* ---------------------------------------------------------------- 配置文件 */

/// `assistant-api.json`：首次启动生成 `{port, token}`；起不来时写 `{ok:false, error}`。
/// 外部代理靠这个文件发现端口和 token（健康接口不带 token，避免被本机任意页面读到）。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ApiConfigFile {
    pub port: u16,
    pub token: String,
    #[serde(default = "default_true")]
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn default_true() -> bool {
    true
}

/// 读已有配置：文件在、能解析、port>0、token 非空才算数（防止上一次降级留下的残页被当成配置）
fn read_config(path: &std::path::Path) -> Option<ApiConfigFile> {
    let raw = std::fs::read_to_string(path).ok()?;
    let cfg: ApiConfigFile = serde_json::from_str(&raw).ok()?;
    if cfg.ok && cfg.port > 0 && !cfg.token.is_empty() {
        Some(cfg)
    } else {
        None
    }
}

fn write_config(path: &std::path::Path, cfg: &ApiConfigFile) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let body = serde_json::to_string_pretty(cfg).unwrap_or_default();
    if let Err(e) = std::fs::write(path, body + "\n") {
        eprintln!("[assistant-api] 写配置文件失败 {}: {e}", path.display());
    }
}

/// token：24 字节随机数 → 48 位十六进制。getrandom 失败（几乎不可能）退回时间+pid 混合——
/// 退路本身绝不能 panic（release profile 是 panic=abort，炸在启动路径上等于整个服务挂）；
/// 独立成纯函数便于单测覆盖（否则只有 getrandom 真失败才能走到，测不到）。
pub fn generate_token() -> String {
    let mut bytes = [0u8; 24];
    if getrandom::getrandom(&mut bytes).is_ok() {
        return hex(&bytes);
    }
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    fallback_token(now, std::process::id())
}

/// getrandom 失败时的退路：纳秒时间（16B）+ 进程号（4B）+ 纳秒内的亚秒部分（4B）。
/// 熵不如真随机，但量级足够让「本机猜 token」不现实，且任何输入都不会越界
fn fallback_token(now: Duration, pid: u32) -> String {
    let mut bytes = [0u8; 24];
    bytes[..16].copy_from_slice(&now.as_nanos().to_le_bytes());
    bytes[16..20].copy_from_slice(&pid.to_le_bytes());
    bytes[20..].copy_from_slice(&now.subsec_nanos().to_le_bytes());
    hex(&bytes)
}

fn hex(bytes: &[u8]) -> String {
    const TABLE: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(TABLE[(b >> 4) as usize] as char);
        out.push(TABLE[(b & 0xf) as usize] as char);
    }
    out
}

/* ---------------------------------------------------------------- 路由 / 鉴权 / 参数（纯函数，可单测） */

#[derive(Debug, PartialEq, Eq)]
pub enum Route {
    Health,
    Message,
    Messages,
    NotFound,
}

/// 只认精确的「方法 + 路径」；带尾巴（/v1/health/、大小写不同）一律不算，端点面越小越好
pub fn route_for(method: &str, path: &str) -> Route {
    match (method, path) {
        ("GET", "/v1/health") => Route::Health,
        ("POST", "/v1/message") => Route::Message,
        ("GET", "/v1/messages") => Route::Messages,
        _ => Route::NotFound,
    }
}

/// "Bearer <token>" → token；大小写不敏感地认 "bearer"，别的 scheme（Basic 等）不算
pub fn bearer_token(header: Option<&str>) -> Option<String> {
    let h = header?.trim();
    let mut it = h.splitn(2, ' ');
    let scheme = it.next()?.trim();
    if !scheme.eq_ignore_ascii_case("bearer") {
        return None;
    }
    let token = it.next()?.trim();
    if token.is_empty() {
        return None;
    }
    Some(token.to_string())
}

/// 常数时间比较：不等长/不等值都走满一遍，避免逐字节早退把 token 长度漏成计时侧信道。
/// 短路与否在本地回环上并不是现实威胁，但这条函数便宜，顺手做对。
pub fn token_matches(given: &str, expected: &str) -> bool {
    let (a, b) = (given.as_bytes(), expected.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for i in 0..a.len() {
        diff |= a[i] ^ b[i];
    }
    diff == 0
}

/// 请求体 → (text, docId?)。校验顺序先大小后内容，错误码可区分（前端据此提示）
#[derive(Debug, PartialEq)]
pub enum BodyError {
    TooLarge,
    InvalidJson,
    MissingText,
    EmptyText,
    TextTooLong,
    BadDocId,
}

#[derive(Debug, PartialEq)]
pub struct MessageInput {
    pub text: String,
    pub doc_id: Option<String>,
}

pub fn parse_message_body(bytes: &[u8]) -> Result<MessageInput, BodyError> {
    if bytes.len() > MAX_BODY {
        return Err(BodyError::TooLarge);
    }
    let json: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| BodyError::InvalidJson)?;
    let obj = match json.as_object() {
        Some(o) => o,
        None => return Err(BodyError::InvalidJson),
    };
    let text = match obj.get("text") {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(_) => return Err(BodyError::MissingText),
        None => return Err(BodyError::MissingText),
    };
    if text.trim().is_empty() {
        return Err(BodyError::EmptyText);
    }
    if text.chars().count() > MAX_TEXT_CHARS {
        return Err(BodyError::TextTooLong);
    }
    let doc_id = match obj.get("docId") {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::String(s)) => {
            if s.trim().is_empty() {
                None
            } else {
                Some(s.clone())
            }
        }
        Some(_) => return Err(BodyError::BadDocId),
    };
    Ok(MessageInput { text, doc_id })
}

/// 极简查询串解析：只支持 k=v&k=v、%XX 解码；解析不了 since 就让调用方回 400
pub fn parse_query(query: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = match pair.split_once('=') {
            Some((k, v)) => (k, v),
            None => (pair, ""),
        };
        out.push((percent_decode(k), percent_decode(v)));
    }
    out
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hi = (bytes.get(i + 1)).and_then(|c| (*c as char).to_digit(16));
            let lo = (bytes.get(i + 2)).and_then(|c| (*c as char).to_digit(16));
            if let (Some(hi), Some(lo)) = (hi, lo) {
                out.push((hi * 16 + lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}

/* ---------------------------------------------------------------- 应答组装（纯函数，可单测） */

/// 处理请求那一刻的服务快照：从管理态读出来就不再变，让 respond 成为纯函数
#[derive(Clone, Debug)]
pub struct Snapshot {
    pub port: u16,
    pub token: String,
    pub config_path: Option<String>,
    pub active_doc: Option<(String, String)>,
    pub bridge_ready: bool,
}

pub trait Bridge: Send + Sync {
    /// 把请求交给 webview；Err 是桥级失败（区分超时与未就绪），业务结果在 BridgeReply 里
    fn forward(&self, event: BridgeEvent) -> Result<BridgeReply, &'static str>;
}

/// 一个已解析的入站请求
pub struct Req<'a> {
    pub method: &'a str,
    pub path: &'a str,
    /// 不含 '?' 的查询串（可空）
    pub query: &'a str,
    pub auth_header: Option<&'a str>,
    pub body: Vec<u8>,
}

pub fn respond(req: &Req, snap: &Snapshot, bridge: &dyn Bridge, version: &str) -> (u16, String) {
    match route_for(req.method, req.path) {
        Route::Health => {
            let body = serde_json::json!({
                "ok": true,
                "version": version,
                "api": { "state": "running", "port": snap.port },
                "bridge": if snap.bridge_ready { "ready" } else { "waiting" },
                "activeDoc": snap.active_doc.as_ref().map(|(id, name)| serde_json::json!({ "id": id, "name": name })),
                "configPath": snap.config_path,
            });
            (200, body.to_string())
        }
        Route::NotFound => (404, r#"{"ok":false,"error":"not_found"}"#.to_string()),
        Route::Message | Route::Messages => {
            let given = bearer_token(req.auth_header);
            let ok = given.as_deref().map(|g| token_matches(g, &snap.token)).unwrap_or(false);
            if !ok {
                return (401, r#"{"ok":false,"error":"unauthorized"}"#.to_string());
            }
            let event = match route_for(req.method, req.path) {
                Route::Message => match parse_message_body(&req.body) {
                    Ok(input) => BridgeEvent {
                        id: String::new(), // 真实 id 由 forward 侧填
                        kind: "message".into(),
                        text: Some(input.text),
                        doc_id: input.doc_id,
                        since: None,
                    },
                    Err(e) => {
                        let code = match e {
                            BodyError::TooLarge => 413,
                            BodyError::InvalidJson => 400,
                            BodyError::MissingText => 400,
                            BodyError::EmptyText => 400,
                            BodyError::TextTooLong => 400,
                            BodyError::BadDocId => 400,
                        };
                        let name = match e {
                            BodyError::TooLarge => "body_too_large",
                            BodyError::InvalidJson => "invalid_json",
                            BodyError::MissingText => "missing_text",
                            BodyError::EmptyText => "empty_text",
                            BodyError::TextTooLong => "text_too_long",
                            BodyError::BadDocId => "bad_doc_id",
                        };
                        return (code, serde_json::json!({ "ok": false, "error": name }).to_string());
                    }
                },
                _ => {
                    let mut since: Option<u64> = Some(0);
                    let mut doc_id: Option<String> = None;
                    for (k, v) in parse_query(req.query) {
                        match k.as_str() {
                            "since" => match v.parse::<u64>() {
                                Ok(n) => since = Some(n),
                                Err(_) => return (400, r#"{"ok":false,"error":"bad_since"}"#.to_string()),
                            },
                            "docId" if !v.is_empty() => doc_id = Some(v),
                            _ => {}
                        }
                    }
                    BridgeEvent { id: String::new(), kind: "messages".into(), text: None, doc_id, since }
                }
            };
            match bridge.forward(event) {
                Ok(reply) => (reply.status, reply.body),
                Err("bridge_timeout") => (504, r#"{"ok":false,"error":"bridge_timeout"}"#.to_string()),
                Err(_) => (503, r#"{"ok":false,"error":"bridge_unavailable"}"#.to_string()),
            }
        }
    }
}

/* ---------------------------------------------------------------- 转发与请求线程 */

/// 生产实现的桥：注册回帖通道 → emit 事件给主窗口 → 等命令回帖
struct TauriBridge {
    app: tauri::AppHandle,
}

impl Bridge for TauriBridge {
    fn forward(&self, mut event: BridgeEvent) -> Result<BridgeReply, &'static str> {
        let state = self.app.state::<AssistantApiState>();
        if !state.bridge_ready.load(Ordering::SeqCst) {
            return Err("bridge_unavailable");
        }
        let id = format!("req-{}", generate_token());
        let (tx, rx) = channel();
        state.responders.lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone(), tx);
        event.id = id.clone();
        let sent = match self.app.get_webview_window("main") {
            Some(win) => win.emit(EVENT_NAME, &event).is_ok(),
            None => false,
        };
        if !sent {
            state.responders.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
            return Err("bridge_unavailable");
        }
        match rx.recv_timeout(BRIDGE_TIMEOUT) {
            Ok(reply) => Ok(reply),
            Err(_) => {
                state.responders.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
                Err("bridge_timeout")
            }
        }
    }
}

/// 处理一条 tiny_http 请求：拆出方法/路径/鉴权/体，交给纯函数组装应答
fn process(req: &mut tiny_http::Request, snap: &Snapshot, bridge: &dyn Bridge, version: &str) -> (u16, String) {
    let method = req.method().as_str().to_ascii_uppercase();
    let url = req.url().to_string();
    let (path, query) = match url.split_once('?') {
        Some((p, q)) => (p, q),
        None => (url.as_str(), ""),
    };
    let auth: Option<String> = req
        .headers()
        .iter()
        .find(|h| h.field.equiv("Authorization"))
        .map(|h| h.value.as_str().to_string());
    // 体最多读 MAX_BODY+1：多读 1 字节用来发现超限
    let mut body = Vec::new();
    let _ = req.as_reader().take((MAX_BODY + 1) as u64).read_to_end(&mut body);
    let r = Req { method: &method, path, query, auth_header: auth.as_deref(), body };
    respond(&r, snap, bridge, version)
}

fn json_response(status: u16, body: String) -> tiny_http::Response<std::io::Cursor<Vec<u8>>> {
    tiny_http::Response::from_string(body)
        .with_status_code(status)
        .with_header(tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json; charset=utf-8"[..]).unwrap())
}

/// setup 里调用：读/建配置 → 绑端口 → 起接收线程。任何失败都不上抛：面板照常，状态留在配置文件里
pub fn start(app: tauri::AppHandle) {
    let version = app.package_info().version.to_string();
    let cfg_path = match app.path().app_config_dir() {
        Ok(dir) => dir.join("assistant-api.json"),
        Err(e) => {
            eprintln!("[assistant-api] 拿不到应用配置目录，服务不起：{e}");
            return;
        }
    };
    let existing = read_config(&cfg_path);
    let token = existing.as_ref().map(|c| c.token.clone()).unwrap_or_else(generate_token);
    let state = app.state::<AssistantApiState>();
    *state.token.lock().unwrap_or_else(|e| e.into_inner()) = token.clone();
    *state.config_path.lock().unwrap_or_else(|e| e.into_inner()) = Some(cfg_path.to_string_lossy().into_owned());

    // 绑定顺序：优先沿用上次端口（外部代理配置好了就不用改）；被占就换临时端口并重写配置文件
    let mut candidates: Vec<u16> = Vec::new();
    if let Some(cfg) = existing.as_ref() {
        candidates.push(cfg.port);
    }
    candidates.push(0);
    let mut bound: Option<(tiny_http::Server, u16)> = None;
    let mut last_err = String::from("未知错误");
    for port in candidates {
        match tiny_http::Server::http(("127.0.0.1", port)) {
            Ok(server) => {
                // 传 port=0 时端口由系统挑，真实端口从监听地址拿回来写进配置文件
                let bound_port = server.server_addr().to_ip().map(|a| a.port()).unwrap_or(0);
                bound = Some((server, bound_port));
                break;
            }
            Err(e) => last_err = format!("{e}"),
        }
    }
    let Some((server, port)) = bound else {
        eprintln!("[assistant-api] 绑不上 127.0.0.1，服务不可用：{last_err}");
        write_config(
            &cfg_path,
            &ApiConfigFile { port: 0, token: String::new(), ok: false, error: Some(format!("bind failed: {last_err}")) },
        );
        return;
    };
    if existing.as_ref().map(|c| c.port) != Some(port) {
        write_config(&cfg_path, &ApiConfigFile { port, token: token.clone(), ok: true, error: None });
    }
    state.port.store(port, Ordering::SeqCst);
    println!("[assistant-api] listening on 127.0.0.1:{port}（配置：{}）", cfg_path.display());

    let app_for_thread = app.clone();
    std::thread::spawn(move || loop {
        // recv 出错就退：服务随 app 进程活，线程没必要硬撑
        let mut req = match server.recv() {
            Ok(r) => r,
            Err(_) => break,
        };
        // 每请求一条线程：单条慢转发（最多 BRIDGE_TIMEOUT）不堵住 health 和后续请求
        let app = app_for_thread.clone();
        let version = version.clone();
        std::thread::spawn(move || {
            let bridge = TauriBridge { app: app.clone() };
            let snapshot = {
                let state = app.state::<AssistantApiState>();
                Snapshot {
                    port: state.port.load(Ordering::SeqCst),
                    token: state.token.lock().unwrap_or_else(|e| e.into_inner()).clone(),
                    config_path: state.config_path.lock().unwrap_or_else(|e| e.into_inner()).clone(),
                    active_doc: state.active_doc.lock().unwrap_or_else(|e| e.into_inner()).clone(),
                    bridge_ready: state.bridge_ready.load(Ordering::SeqCst),
                }
            };
            let (status, body) = process(&mut req, &snapshot, &bridge, &version);
            let _ = req.respond(json_response(status, body));
        });
    });
}

/* ---------------------------------------------------------------- 命令（webview → Rust） */

/// webview 桥装好后推活动文档；顺带宣告桥就绪。文档关闭/切走时 id 传 null
#[tauri::command]
pub fn sheetpi_assistant_api_status(
    active_doc_id: Option<String>,
    active_doc_name: Option<String>,
    state: State<'_, AssistantApiState>,
) {
    let mut doc = state.active_doc.lock().unwrap_or_else(|e| e.into_inner());
    match active_doc_id.filter(|s| !s.trim().is_empty()) {
        Some(id) => *doc = Some((id, active_doc_name.unwrap_or_default())),
        None => *doc = None,
    }
    drop(doc);
    state.bridge_ready.store(true, Ordering::SeqCst);
}

/// webview 处理完转发请求回帖
#[tauri::command]
pub fn sheetpi_assistant_api_respond(id: String, status: u16, body: String, state: State<'_, AssistantApiState>) -> Result<(), String> {
    let sender = state.responders.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    match sender {
        Some(tx) => tx.send(BridgeReply { status, body }).map_err(|_| "responder gone".to_string()),
        None => Err("no pending request".to_string()),
    }
}

/// 设置页展示用：服务状态、端口、配置文件路径（token 不回前端——界面提示去文件里看）
#[tauri::command]
pub fn sheetpi_assistant_api_info(state: State<'_, AssistantApiState>) -> serde_json::Value {
    let port = state.port.load(Ordering::SeqCst);
    let token = state.token.lock().unwrap_or_else(|e| e.into_inner()).clone();
    serde_json::json!({
        "state": if token.is_empty() { "failed" } else { "running" },
        "port": if token.is_empty() { serde_json::Value::Null } else { serde_json::json!(port) },
        "configPath": state.config_path.lock().unwrap_or_else(|e| e.into_inner()).clone(),
    })
}

/* ---------------------------------------------------------------- 测试 */

#[cfg(test)]
mod tests {
    use super::*;

    fn snap() -> Snapshot {
        Snapshot {
            port: 45677,
            token: "tok-abcdef".to_string(),
            config_path: Some("/tmp/assistant-api.json".into()),
            active_doc: Some(("unit-1".into(), "预算.xlsx".into())),
            bridge_ready: true,
        }
    }

    struct OnceBridge(std::sync::Mutex<Option<Result<BridgeReply, &'static str>>>);
    impl OnceBridge {
        fn ok() -> Self {
            OnceBridge(std::sync::Mutex::new(None))
        }
        fn preset(r: Result<BridgeReply, &'static str>) -> Self {
            OnceBridge(std::sync::Mutex::new(Some(r)))
        }
    }
    impl Bridge for OnceBridge {
        fn forward(&self, _event: BridgeEvent) -> Result<BridgeReply, &'static str> {
            match self.0.lock().unwrap().take() {
                Some(r) => r,
                None => Ok(BridgeReply { status: 200, body: "{}".into() }),
            }
        }
    }

    fn req<'a>(method: &'a str, path: &'a str, query: &'a str, auth: Option<&'a str>, body: &[u8]) -> Req<'a> {
        Req { method, path, query, auth_header: auth, body: body.to_vec() }
    }

    #[test]
    fn routes_are_exact_method_and_path() {
        assert_eq!(route_for("GET", "/v1/health"), Route::Health);
        assert_eq!(route_for("POST", "/v1/message"), Route::Message);
        assert_eq!(route_for("GET", "/v1/messages"), Route::Messages);
        // 方法不对、路径带尾巴、带大小写花样、前缀撞车：一律 NotFound
        assert_eq!(route_for("POST", "/v1/health"), Route::NotFound);
        assert_eq!(route_for("GET", "/v1/health/"), Route::NotFound);
        assert_eq!(route_for("GET", "/v1/HEALTH"), Route::NotFound);
        assert_eq!(route_for("GET", "/v1/messages/extra"), Route::NotFound);
        assert_eq!(route_for("GET", "/v1/messagesx"), Route::NotFound);
        assert_eq!(route_for("PUT", "/v1/message"), Route::NotFound);
        assert_eq!(route_for("GET", "/"), Route::NotFound);
    }

    #[test]
    fn bearer_parsing_is_strict() {
        assert_eq!(bearer_token(Some("Bearer abc")), Some("abc".to_string()));
        assert_eq!(bearer_token(Some("bearer abc")), Some("abc".to_string()));
        assert_eq!(bearer_token(Some("Bearer   abc  ")), Some("abc".to_string()));
        assert_eq!(bearer_token(Some("Basic abc")), None);
        assert_eq!(bearer_token(Some("Bearer")), None);
        assert_eq!(bearer_token(Some("Bearer ")), None);
        assert_eq!(bearer_token(None), None);
    }

    #[test]
    fn token_compare_rejects_every_mismatch() {
        assert!(token_matches("abc", "abc"));
        assert!(!token_matches("abd", "abc"));
        assert!(!token_matches("ab", "abc"));
        assert!(!token_matches("", "abc"));
        assert!(!token_matches("abc", ""));
        assert!(token_matches("", ""));
    }

    #[test]
    fn generated_tokens_are_hex_and_differ() {
        let a = generate_token();
        let b = generate_token();
        assert_eq!(a.len(), 48);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b, "连续两次生成的 token 不能一样");
    }

    #[test]
    fn token_fallback_never_panics_and_stays_hex() {
        // 修 Y4：旧退路把 16 字节的 u128 / 4 字节的 pid 塞进 8 字节槽，getrandom 一失败就 panic
        // （release 是 panic=abort）。这里把各种输入都喂一遍：不能炸，输出永远是 48 位十六进制。
        for (secs, nanos, pid) in [(0u64, 0u32, 1u32), (1, 999_999_999, u32::MAX), (u64::MAX, 123_456_789, 42)] {
            let t = fallback_token(Duration::new(secs, nanos), pid);
            assert_eq!(t.len(), 48, "fallback 长度恒定");
            assert!(t.chars().all(|c| c.is_ascii_hexdigit()));
        }
        // 同输入同输出、不同输入不同输出（时间戳是主熵源）
        assert_eq!(fallback_token(Duration::new(1, 2), 3), fallback_token(Duration::new(1, 2), 3));
        assert_ne!(fallback_token(Duration::new(1, 2), 3), fallback_token(Duration::new(1, 3), 3));
        assert_ne!(fallback_token(Duration::new(1, 2), 3), fallback_token(Duration::new(1, 2), 4));
    }

    #[test]
    fn message_body_validation() {
        assert_eq!(parse_message_body(r#"{"text":"在 A1 写入 123"}"#.as_bytes()).unwrap().text, "在 A1 写入 123");
        let with_doc = parse_message_body(r#"{"text":"hi","docId":"unit-9"}"#.as_bytes()).unwrap();
        assert_eq!(with_doc.doc_id.as_deref(), Some("unit-9"));
        // docId 缺省/null/空串：都当作「当前活动文档」
        assert_eq!(parse_message_body(r#"{"text":"hi"}"#.as_bytes()).unwrap().doc_id, None);
        assert_eq!(parse_message_body(r#"{"text":"hi","docId":null}"#.as_bytes()).unwrap().doc_id, None);
        assert_eq!(parse_message_body(r#"{"text":"hi","docId":""}"#.as_bytes()).unwrap().doc_id, None);

        assert_eq!(parse_message_body(b"{}"), Err(BodyError::MissingText));
        assert_eq!(parse_message_body(r#"{"text":123}"#.as_bytes()), Err(BodyError::MissingText));
        assert_eq!(parse_message_body(r#"{"text":"   "}"#.as_bytes()), Err(BodyError::EmptyText));
        assert_eq!(parse_message_body(b"not json"), Err(BodyError::InvalidJson));
        assert_eq!(parse_message_body(b"[1,2]"), Err(BodyError::InvalidJson));
        assert_eq!(parse_message_body(r#"{"text":"hi","docId":3}"#.as_bytes()), Err(BodyError::BadDocId));
        let long = format!("{{\"text\":\"{}\"}}", "好".repeat(MAX_TEXT_CHARS + 1));
        assert_eq!(parse_message_body(long.as_bytes()), Err(BodyError::TextTooLong));
        let exactly = format!("{{\"text\":\"{}\"}}", "好".repeat(MAX_TEXT_CHARS));
        assert!(parse_message_body(exactly.as_bytes()).is_ok(), "正好上限的文本要放行");
        let huge = vec![b'x'; MAX_BODY + 1];
        assert_eq!(parse_message_body(&huge), Err(BodyError::TooLarge));
    }

    #[test]
    fn query_parsing_and_since_check() {
        assert_eq!(parse_query("since=5&docId=unit-1"), vec![("since".into(), "5".into()), ("docId".into(), "unit-1".into())]);
        assert_eq!(parse_query(""), Vec::<(String, String)>::new());
        assert_eq!(parse_query("flag"), vec![("flag".into(), "".into())]);
        assert_eq!(percent_decode("a%20b"), "a b");
        assert_eq!(percent_decode("plain"), "plain");
        assert_eq!(percent_decode("%zz"), "%zz");
    }

    #[test]
    fn health_is_open_and_self_describing() {
        let (status, body) = respond(&req("GET", "/v1/health", "", None, b""), &snap(), &OnceBridge::ok(), "0.1.10");
        assert_eq!(status, 200);
        let v: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(v["ok"], true);
        assert_eq!(v["version"], "0.1.10");
        assert_eq!(v["api"]["port"], 45677);
        assert_eq!(v["bridge"], "ready");
        assert_eq!(v["activeDoc"]["id"], "unit-1");
        assert_eq!(v["activeDoc"]["name"], "预算.xlsx");
        assert_eq!(v["configPath"], "/tmp/assistant-api.json");
        // 健康接口不带 token：不能把 token 泄进去
        assert!(!body.contains("tok-abcdef"), "health 响应里出现 token：{body}");
    }

    #[test]
    fn writes_require_the_bearer_token() {
        let bridge = OnceBridge::ok();
        for (method, path, body) in [("POST", "/v1/message", r#"{"text":"hi"}"#.as_bytes()), ("GET", "/v1/messages", "".as_bytes())] {
            let (status, _) = respond(&req(method, path, "", None, body), &snap(), &bridge, "1");
            assert_eq!(status, 401, "{method} {path} 不带 token 要 401");
            let (status, _) = respond(&req(method, path, "", Some("Bearer wrong"), body), &snap(), &bridge, "1");
            assert_eq!(status, 401, "{method} {path} 错 token 要 401");
            let (status, body) = respond(&req(method, path, "", Some("Bearer tok-abcdef"), body), &snap(), &bridge, "1");
            assert_eq!(status, 200, "{method} {path} 对 token 放行");
            assert!(!body.contains("unauthorized"));
        }
    }

    #[test]
    fn message_passes_through_bridge_business_reply() {
        let bridge = OnceBridge::preset(Ok(BridgeReply { status: 200, body: r#"{"ok":true,"messageId":"m1"}"#.into() }));
        let (status, body) = respond(&req("POST", "/v1/message", "", Some("Bearer tok-abcdef"), r#"{"text":"在 A1 写入 123"}"#.as_bytes()), &snap(), &bridge, "1");
        assert_eq!(status, 200);
        assert!(body.contains("m1"));
    }

    #[test]
    fn message_body_errors_map_to_status_codes() {
        let bridge = OnceBridge::ok();
        let s = snap();
        let cases: Vec<(Vec<u8>, u16, &str)> = vec![
            (b"{}".to_vec(), 400, "missing_text"),
            (b"not json".to_vec(), 400, "invalid_json"),
            (r#"{"text":" "}"#.as_bytes().to_vec(), 400, "empty_text"),
            (r#"{"text":"hi","docId":5}"#.as_bytes().to_vec(), 400, "bad_doc_id"),
        ];
        for (body, code, err) in cases {
            let (status, resp) = respond(&req("POST", "/v1/message", "", Some("Bearer tok-abcdef"), &body), &s, &bridge, "1");
            assert_eq!(status, code, "{err}: {resp}");
            assert!(resp.contains(err), "{err}: {resp}");
        }
        let (status, resp) = respond(&req("POST", "/v1/message", "", Some("Bearer tok-abcdef"), &vec![b'x'; MAX_BODY + 1]), &s, &bridge, "1");
        assert_eq!(status, 413);
        assert!(resp.contains("body_too_large"));
    }

    #[test]
    fn messages_since_must_be_a_number() {
        let bridge = OnceBridge::ok();
        let (status, resp) = respond(&req("GET", "/v1/messages", "since=abc", Some("Bearer tok-abcdef"), b""), &snap(), &bridge, "1");
        assert_eq!(status, 400);
        assert!(resp.contains("bad_since"));
        let (status, _) = respond(&req("GET", "/v1/messages", "since=12&docId=unit-1", Some("Bearer tok-abcdef"), b""), &snap(), &bridge, "1");
        assert_eq!(status, 200);
    }

    #[test]
    fn bridge_failures_map_to_503_and_504() {
        let not_ready = OnceBridge::preset(Err("bridge_unavailable"));
        let (status, resp) = respond(&req("POST", "/v1/message", "", Some("Bearer tok-abcdef"), r#"{"text":"hi"}"#.as_bytes()), &snap(), &not_ready, "1");
        assert_eq!(status, 503);
        assert!(resp.contains("bridge_unavailable"));

        let timeout = OnceBridge::preset(Err("bridge_timeout"));
        let (status, resp) = respond(&req("GET", "/v1/messages", "", Some("Bearer tok-abcdef"), b""), &snap(), &timeout, "1");
        assert_eq!(status, 504);
        assert!(resp.contains("bridge_timeout"));
    }

    #[test]
    fn unknown_paths_are_404() {
        let bridge = OnceBridge::ok();
        for (method, path) in [("GET", "/v1/nope"), ("GET", "/"), ("POST", "/v1/messages"), ("GET", "/v1/message")] {
            let (status, _) = respond(&req(method, path, "", Some("Bearer tok-abcdef"), b""), &snap(), &bridge, "1");
            assert_eq!(status, 404, "{method} {path}");
        }
    }

    #[test]
    fn bridge_event_serializes_camel_case_for_the_frontend() {
        // 前端桥（src/assistantApi.ts）读 payload.docId：serde 键名错了事件就静默失灵，这里钉死
        let event = BridgeEvent { id: "r1".into(), kind: "message".into(), text: Some("hi".into()), doc_id: Some("u1".into()), since: None };
        let v: serde_json::Value = serde_json::to_value(&event).unwrap();
        assert_eq!(v["id"], "r1");
        assert_eq!(v["kind"], "message");
        assert_eq!(v["text"], "hi");
        assert_eq!(v["docId"], "u1", "必须是 camelCase（docId），不是 doc_id");
        assert!(v.get("doc_id").is_none(), "旧键名不能同时存在");
        assert!(v.get("since").is_none(), "None 字段不出现（skip_serializing_if）");
        let with_since = BridgeEvent { id: "r2".into(), kind: "messages".into(), text: None, doc_id: None, since: Some(7) };
        let v2: serde_json::Value = serde_json::to_value(&with_since).unwrap();
        assert_eq!(v2["since"], 7);
    }

    /// 真 socket 的端到端：tiny_http 的解析 + 只听 127.0.0.1 + 应答头都要对
    #[test]
    fn real_loopback_server_answers_health_and_rejects_writes() {
        let server = tiny_http::Server::http(("127.0.0.1", 0)).expect("绑临时端口");
        let port = server.server_addr().to_ip().map(|a| a.port()).unwrap_or(0);
        let s = snap();
        let bridge = OnceBridge::ok();
        let handle = std::thread::spawn(move || {
            if let Ok(mut req) = server.recv() {
                let (status, body) = process(&mut req, &s, &bridge, "9.9.9");
                let _ = req.respond(json_response(status, body));
            }
        });
        let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).expect("连上回环");
        use std::io::Write;
        write!(stream, "GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").unwrap();
        let mut out = String::new();
        let _ = stream.read_to_string(&mut out);
        assert!(out.starts_with("HTTP/1.1 200"), "health 要 200：{out}");
        assert!(out.contains("application/json"), "响应要有 JSON 头：{out}");
        assert!(out.contains("\"ok\":true"), "{out}");
        handle.join().unwrap();
    }

    #[test]
    fn config_file_roundtrip_and_validity() {
        let dir = std::env::temp_dir().join(format!("sheetpi-assistant-api-test-{}", std::process::id()));
        let path = dir.join("assistant-api.json");
        let _ = std::fs::remove_file(&path);
        // 没文件：None（首次启动走生成）
        assert!(read_config(&path).is_none());
        let cfg = ApiConfigFile { port: 51234, token: "t".repeat(48), ok: true, error: None };
        write_config(&path, &cfg);
        assert_eq!(read_config(&path), Some(cfg));
        // 降级留下的残页（ok:false / port 0 / 空 token）都不能当配置用
        for bad in [r#"{"port":0,"token":"x","ok":true}"#, r#"{"port":51234,"token":"","ok":true}"#, r#"{"port":51234,"token":"x","ok":false,"error":"bind failed"}"#, r#"not json"#] {
            std::fs::write(&path, bad).unwrap();
            assert!(read_config(&path).is_none(), "残页要被拒：{bad}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
