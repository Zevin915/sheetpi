//! 客户端联网搜索 + 读网页（2026-12-24）：给本地 provider / 非 flash DeepSeek 模型用的应用内置搜索。
//! 桌面端原生命令绕开 WebView 的 CORS；解析是"尽力而为"——搜索结果页改版可能失败，
//! 失败时回执 {error} 让模型改用自身知识回答（工具描述里已如实说明）。
//! SSRF：read_url 只放行 http/https，主机走"简单黑名单"（loopback / 内网段 / 链路本地 / metadata 地址）；
//! 用户手输的公网 URL 照常可读。DNS 解析级绕过不设防（按简单黑名单口径）。

use serde::Serialize;

pub const MAX_RESULTS: usize = 8;
pub const READ_MAX_CHARS: usize = 30000;
const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 SheetPi/0.1";
const TIMEOUT_SECS: u64 = 15;

#[derive(Serialize)]
pub struct WebSearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

#[derive(Serialize)]
pub struct ReadResult {
    pub text: String,
    pub truncated: bool,
}

fn agent() -> ureq::Agent {
    // I3（2026-12-24）：禁用自动重定向（ureq 默认跟随 10 跳且不重新校验目标）——
    // 改由 fetch_text 逐跳手动跟随，每一跳都过 validate（read_url 的主机黑名单防 SSRF 绕过）
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .max_redirects(0)
        .timeout_global(Some(std::time::Duration::from_secs(TIMEOUT_SECS)))
        .build()
        .new_agent()
}

/// 逐跳跟随重定向（≤MAX_HOPS），每一跳都过 validate 校验；validate 为空则只抓 2xx
fn fetch_text(url: &str, validate: Option<&dyn Fn(&str) -> Result<(), String>>) -> Result<String, String> {
    let agent = agent();
    let mut current = url.to_string();
    for _hop in 0..MAX_HOPS {
        if let Some(v) = validate {
            v(&current)?;
        }
        let mut res = agent
            .get(&current)
            .header("User-Agent", UA)
            .call()
            .map_err(|e| format!("请求失败: {e}"))?;
        let status = res.status().as_u16();
        if (300..400).contains(&status) {
            let loc = res.headers().get("location").and_then(|v| v.to_str().ok()).map(|s| s.to_string());
            let body = res.body_mut().read_to_string().unwrap_or_default();
            let _ = body;
            match loc {
                Some(l) => {
                    // 相对路径按当前 URL 解析
                    current = resolve_redirect(&current, &l);
                    continue;
                }
                None => return Err(format!("HTTP {status} 无 Location")),
            }
        }
        let body = res
            .body_mut()
            .read_to_string()
            .map_err(|e| format!("读取响应失败: {e}"))?;
        if !(200..300).contains(&status) {
            return Err(format!("HTTP {status}"));
        }
        return Ok(body);
    }
    Err("重定向次数过多".into())
}

/// 以当前 URL 为基准解析 Location（RFC 3986 §5.3 参照合并）：
/// 绝对 URL 原样；协议相对 //host/path 保留**当前** scheme；根相对 /path 挂到 host；
/// 裸相对合并到**当前路径的目录**（去掉最后一段），不再拼在整条路径后。
fn resolve_redirect(base: &str, location: &str) -> String {
    let loc = location.trim();
    if loc.starts_with("http://") || loc.starts_with("https://") { return loc.to_string(); }
    // scheme://authority[/path...][?query][#frag]
    let (scheme_end, authority_start) = match base.find("://") { Some(p) => (p, p + 3), None => return format!("{base}/{loc}") };
    let authority_end = base[authority_start..].find('/').map(|p| authority_start + p).unwrap_or(base.len());
    if let Some(rest) = loc.strip_prefix("//") { return format!("{}://{}{}", &base[..scheme_end], rest, ""); }
    let base_path = &base[authority_end..];   // 含前导 '/'，不含 query/frag（fetch 时已去掉；有也无妨）
    if loc.starts_with('/') { return format!("{}{}{}", &base[..authority_end], loc, ""); }
    // 裸相对：取 base_path 目录部分（到最后一个 '/'）；基址无路径时补根 '/'
    let dir_end = base_path.rfind('/').map(|p| authority_end + p + 1).unwrap_or(authority_end);
    let prefix = &base[..dir_end];
    let sep = if prefix.ends_with('/') { "" } else { "/" };
    format!("{}{}{}", prefix, sep, loc)
}

const MAX_HOPS: usize = 4;

/// 搜索关键词的 percent 编码：只留 RFC 3986 unreserved，其余逐字节转 %XX
pub fn urlencode_component(s: &str) -> String {
    let mut out = String::new();
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(*b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

/// %XX 序列解码（UTF-8）；非法序列原样保留
pub fn decode_percent(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() + 1 && i + 2 <= bytes.len() - 1 + 1 {
            let hex = |b: u8| -> Option<u8> {
                match b {
                    b'0'..=b'9' => Some(b - b'0'),
                    b'a'..=b'f' => Some(b - b'a' + 10),
                    b'A'..=b'F' => Some(b - b'A' + 10),
                    _ => None,
                }
            };
            if i + 2 < bytes.len() {
                if let (Some(h), Some(l)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                    out.push(h * 16 + l);
                    i += 3;
                    continue;
                }
            }
            out.push(bytes[i]);
            i += 1;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// 常见 HTML 实体 + 十六进制/十进制数字实体
pub fn decode_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(pos) = rest.find('&') {
        out.push_str(&rest[..pos]);
        let tail = &rest[pos..];
        let semi = match tail.find(';') { Some(p) if p <= 10 => p, _ => { out.push('&'); rest = &tail[1..]; continue; } };
        let name = &tail[1..semi];
        let decoded = match name {
            "amp" => "&",
            "lt" => "<",
            "gt" => ">",
            "quot" => "\"",
            "apos" => "'",
            "nbsp" => "\u{00a0}",
            "ldquo" | "rdquo" => "\"",
            "lsquo" | "rsquo" => "'",
            "middot" => "·",
            "hellip" | "mldr" => "…",
            "mdash" => "—",
            "ndash" => "–",
            _ => {
                if let Some(hex) = name.strip_prefix("#x").or_else(|| name.strip_prefix("#X")) {
                    match u32::from_str_radix(hex, 16).ok().and_then(char::from_u32) { Some(c) => { out.push(c); rest = &tail[semi + 1..]; continue; }, None => "" }
                } else if let Some(dec) = name.strip_prefix('#') {
                    match dec.parse::<u32>().ok().and_then(char::from_u32) { Some(c) => { out.push(c); rest = &tail[semi + 1..]; continue; }, None => "" }
                } else { "" }
            }
        };
        out.push_str(decoded);
        rest = &tail[semi + 1..];
    }
    out.push_str(rest);
    out
}

/// 去掉所有 <tag> / </tag>（无属性解析；属性里带 > 的极端写法不设防）
pub fn strip_tags(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(lt) = rest.find('<') {
        out.push_str(&rest[..lt]);
        match rest[lt..].find('>') {
            Some(gt) => rest = &rest[lt + gt + 1..],
            None => { out.push('<'); rest = &rest[lt + 1..]; }
        }
    }
    out.push_str(rest);
    out
}

fn remove_block(s: &str, open: &str, close: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    loop {
        match rest.to_ascii_lowercase().find(open) {
            Some(p) => {
                out.push_str(&rest[..p]);
                match rest[p..].to_ascii_lowercase().find(close) {
                    Some(q) => rest = &rest[p + q + close.len()..],
                    None => { out.push_str(&rest[p..]); break; }
                }
            }
            None => { out.push_str(rest); break; }
        }
    }
    out
}

/// DDG 的跳转链接 `//duckduckgo.com/l/?uddg=<encoded>&rut=...` → 真实 URL
pub fn decode_ddg_href(href: &str) -> Option<String> {
    let h = href.trim();
    if h.starts_with("http://") || h.starts_with("https://") { return Some(h.to_string()); }
    let idx = h.find("uddg=")?;
    let enc = &h[idx + 5..];
    let end = enc.find('&').unwrap_or(enc.len());
    let decoded = decode_percent(&enc[..end]);
    if decoded.starts_with("http://") || decoded.starts_with("https://") { Some(decoded) } else { None }
}

fn find_from(s: &str, from: usize, needle: &str) -> Option<usize> {
    if from >= s.len() { return None; }
    s[from..].find(needle).map(|p| p + from)
}

/// 解析 DuckDuckGo HTML 结果页（html.duckduckgo.com/html/?q=...）：标题/真实链接/摘要。
/// 纯函数（带记录的 fixture 测试）——结果页改版会失效，由调用方如实上报。
pub fn parse_ddg_results(html: &str, max: usize) -> Vec<WebSearchResult> {
    let mut out: Vec<WebSearchResult> = Vec::new();
    let mut cursor = 0usize;
    while out.len() < max {
        let a = match find_from(html, cursor, "class=\"result__a\"") { Some(p) => p, None => break };
        let tag_start = html[..a].rfind("<a ").unwrap_or(a);
        let tag_end = html[a..].find("</a>").map(|p| a + p).unwrap_or(html.len()).min(html.len());
        // 标题 = 开标签之后的内文（属性里没有标题文本）
        let open_end = html[tag_start..].find('>').map(|p| tag_start + p + 1).unwrap_or(tag_end);
        let title = decode_entities(&strip_tags(&html[open_end..tag_end])).trim().to_string();
        let href = {
            let tag_html = &html[tag_start..open_end];
            let hs = tag_html.find("href=\"").map(|p| p + 6);
            match hs {
                Some(p) => {
                    let rest = &tag_html[p..];
                    let e = rest.find('"').unwrap_or(rest.len());
                    rest[..e].to_string()
                }
                None => String::new(),
            }
        };
        let snippet = match find_from(html, tag_end, "class=\"result__snippet\"") {
            Some(p) => {
                let inner_start = html[p..].find('>').map(|q| p + q + 1).unwrap_or(p);
                let se = html[inner_start..].find("</a>").map(|q| inner_start + q).unwrap_or(html.len());
                decode_entities(&strip_tags(&html[inner_start..se])).trim().to_string()
            }
            None => String::new(),
        };
        if let Some(url) = decode_ddg_href(&href) {
            if !title.is_empty() && !url.trim().is_empty() {
                out.push(WebSearchResult { title, url: url.trim().to_string(), snippet });
            }
        }
        cursor = tag_end;
    }
    out
}

/// 去脚本/样式 + 标签转文本 + 实体解码 + 压空行，按 cap 截断（返回是否被截）
pub fn html_to_text(html: &str, cap: usize) -> (String, bool) {
    let s = remove_block(&remove_block(&remove_block(html, "<script", "</script>"), "<style", "</style>"), "<!--", "-->");
    let s = s
        .replace("<br", "\n<br")
        .replace("</p>", "\n</p>\n")
        .replace("</li>", "\n</li>\n")
        .replace("</h1>", "\n</h1>\n")
        .replace("</h2>", "\n</h2>\n")
        .replace("</h3>", "\n</h3>\n")
        .replace("</tr>", "\n</tr>\n")
        .replace("</div>", "\n</div>\n")
        .replace("</title>", "\n</title>\n");
    let text = decode_entities(&strip_tags(&s));
    let mut out = String::new();
    let mut blank = true;
    for line in text.lines() {
        let l = line.trim();
        if l.is_empty() {
            if !blank { out.push('\n'); blank = true; }
        } else {
            blank = false;
            out.push_str(l);
            out.push('\n');
        }
    }
    let truncated = out.len() > cap;
    let mut clipped = out;
    if truncated {
        let mut boundary = cap;
        while boundary > 0 && !clipped.is_char_boundary(boundary) { boundary -= 1; }
        clipped.truncate(boundary);
    }
    (clipped, truncated)
}

/// read_url 的主机黑名单：loopback / 内网段 / 链路本地 / metadata 地址 / localhost 域名
pub fn is_blocked_host(host: &str) -> bool {
    let h = host.trim_matches(|c| c == '[' || c == ']').trim().to_ascii_lowercase();
    if h.is_empty() || h == "localhost" || h.ends_with(".localhost") || h.ends_with(".local") || h == "0.0.0.0" {
        return true;
    }
    if let Ok(ip) = h.parse::<std::net::IpAddr>() {
        return match ip {
            std::net::IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified() || v4.octets()[0] == 0,
            std::net::IpAddr::V6(v6) => {
                // I3 附加：IPv4-mapped IPv6（::ffff:10.0.0.5 之类）按映射后的 v4 规则判
                if let Some(v4) = v6.to_ipv4_mapped() {
                    v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified() || v4.octets()[0] == 0
                } else {
                    v6.is_loopback() || v6.is_unspecified() || (v6.segments()[0] & 0xfe00) == 0xfc00 || (v6.segments()[0] & 0xffc0) == 0xfe80
                }
            },
        };
    }
    false
}

pub fn validate_read_url(url: &str) -> Result<(), String> {
    let parsed = tauri::Url::parse(url).map_err(|_| format!("URL 无效: {url}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!("只支持 http/https：{url}"));
    }
    let host = parsed.host_str().unwrap_or_default();
    if host.is_empty() { return Err("URL 缺少主机名".into()); }
    if is_blocked_host(host) { return Err(format!("拒绝访问内网/保留地址：{host}")); }
    Ok(())
}

fn web_search_blocking(query: String) -> Result<Vec<WebSearchResult>, String> {
    let q = query.trim();
    if q.is_empty() { return Err("搜索关键词为空".into()); }
    let url = format!("https://html.duckduckgo.com/html/?q={}", urlencode_component(q));
    // 搜索页固定 DDG；重定向目标也过同一黑名单（防把内网响应带进模型上下文）
    let html = fetch_text(&url, Some(&|u: &str| validate_read_url(&u)))?;
    Ok(parse_ddg_results(&html, MAX_RESULTS))
}

fn read_url_blocking(url: String) -> Result<ReadResult, String> {
    validate_read_url(&url)?;
    let html = fetch_text(&url, Some(&|u: &str| validate_read_url(&u)))?;
    let (text, truncated) = html_to_text(&html, READ_MAX_CHARS);
    if text.trim().is_empty() { return Err("页面没有可读文本（可能是纯脚本渲染页）".into()); }
    Ok(ReadResult { text, truncated })
}

/// 客户端联网搜索（Ask 2026-12-24）：DuckDuckGo HTML 端点，尽力解析；失败给 Err 让模型改用已知知识
#[tauri::command]
pub async fn sheetpi_web_search(query: String) -> Result<Vec<WebSearchResult>, String> {
    tauri::async_runtime::spawn_blocking(move || web_search_blocking(query))
        .await
        .map_err(|e| format!("搜索任务调度失败: {e}"))?
}

/// 读网页正文（Ask 2026-12-24）：http/https + 主机黑名单 + HTML 转文本（≤30k 字符）
#[tauri::command]
pub async fn sheetpi_read_url(url: String) -> Result<ReadResult, String> {
    tauri::async_runtime::spawn_blocking(move || read_url_blocking(url))
        .await
        .map_err(|e| format!("读网页任务调度失败: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 按真实结果页结构记录的 fixture（精简到 3 条结果）
    const DDG_FIXTURE: &str = r#"<html><body>
<div class="result results_links results_links_default">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.example.com%2Fnews%2F2026&amp;rut=abc123">Example News <b>2026</b> 年度报告</a>
  </h2>
  <a class="result__snippet" href="https://www.example.com/news/2026">Example 发布了 &quot;2026 年度报告&quot;，要点是…… &nbsp;全文 12 页。</a>
</div>
<div class="result results_links">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="https://direct.example.org/page">直接链接的页面</a>
  </h2>
  <a class="result__snippet" href="https://direct.example.org/page">这条结果的 href 是直链，不走跳转。</a>
</div>
<div class="result">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="/l/?uddg=https%3A%2F%2Fwww.example.net%2Fx&amp;rut=zzz">第三条 &middot; 结果</a>
  </h2>
  <a class="result__snippet" href="/l/?uddg=x">第三条摘要</a>
</div>
</body></html>"#;

    #[test]
    fn parse_extracts_title_url_snippet() {
        let r = parse_ddg_results(DDG_FIXTURE, 8);
        assert_eq!(r.len(), 3);
        assert_eq!(r[0].url, "https://www.example.com/news/2026");
        assert_eq!(r[0].title, "Example News 2026 年度报告");
        assert!(r[0].snippet.contains("2026 年度报告"), "snippet: {}", r[0].snippet);
        assert!(!r[0].snippet.contains('&'));
        assert_eq!(r[1].url, "https://direct.example.org/page");
        assert_eq!(r[1].title, "直接链接的页面");
        assert_eq!(r[2].url, "https://www.example.net/x");
        assert_eq!(r[2].title, "第三条 · 结果");
    }

    #[test]
    fn parse_respects_max() {
        assert_eq!(parse_ddg_results(DDG_FIXTURE, 2).len(), 2);
        assert!(parse_ddg_results("没有结果的页面", 8).is_empty());
    }

    #[test]
    fn urldecode_and_entities() {
        assert_eq!(decode_percent("https%3A%2F%2Fwww.example.com%2Fnews%2F2026"), "https://www.example.com/news/2026");
        assert_eq!(decode_percent("a%20b+%E4%B8%AD"), "a b+中");
        assert_eq!(decode_entities("a &amp; b &lt;tag&gt; &#x4e2d;&#25991;"), "a & b <tag> 中文");
    }

    #[test]
    fn urlencode_matches_rfc_unreserved() {
        assert_eq!(urlencode_component("aBc-_.~"), "aBc-_.~");
        assert_eq!(urlencode_component("中文 空格"), "%E4%B8%AD%E6%96%87%20%E7%A9%BA%E6%A0%BC");
        assert_eq!(urlencode_component("a&b=c"), "a%26b%3Dc");
    }

    #[test]
    fn html_to_text_strips_scripts_and_tags() {
        let (text, truncated) = html_to_text("<html><head><title>T</title><style>p{color:red}</style></head><body><script>var x=1;</script><h1>标题一</h1><p>第一段 &amp; 说明</p><p>第二段</p></body></html>", 30000);
        assert!(!truncated);
        assert!(text.contains("标题一"), "text: {text}");
        assert!(text.contains("第一段 & 说明"));
        assert!(text.contains("第二段"));
        assert!(!text.contains("var x"));
        assert!(!text.contains("color:red"));
        assert!(!text.contains('<'));
    }

    #[test]
    fn html_to_text_truncates_at_char_boundary() {
        let long = format!("{}{}", "中".repeat(20000), "尾巴内容");
        let (text, truncated) = html_to_text(&long, 100);
        assert!(truncated);
        assert!(text.chars().count() <= 100 + 2);
        assert!(text.is_char_boundary(text.len()));
    }

    #[test]
    fn host_blocklist() {
        for h in ["localhost", "sub.localhost", "myhost.local", "127.0.0.1", "10.1.2.3", "192.168.0.9", "172.16.0.1", "169.254.169.254", "0.0.0.0", "[::1]", "fe80::1", "fd00::5"] {
            assert!(is_blocked_host(h), "应拦截 {h}");
        }
        for h in ["example.com", "www.example.org", "8.8.8.8", "172.32.0.1", "news.example.com"] {
            assert!(!is_blocked_host(h), "应放行 {h}");
        }
    }

    #[test]
    fn read_url_validation() {
        assert!(validate_read_url("https://www.example.com").is_ok());
        assert!(validate_read_url("http://example.com/x?y=1").is_ok());
        assert!(validate_read_url("ftp://example.com").is_err());
        assert!(validate_read_url("https://127.0.0.1/x").is_err());
        assert!(validate_read_url("https://localhost:8901/x").is_err());
        assert!(validate_read_url("not a url").is_err());
    }
}

#[cfg(test)]
mod redirect_tests {
    use super::*;

    #[test]
    fn resolve_redirect_forms() {
        assert_eq!(resolve_redirect("https://a.com/x", "https://b.com/y"), "https://b.com/y");
        // 协议相对保留当前 scheme（http 目标不再被强行升级到 https）
        assert_eq!(resolve_redirect("http://a.com/x", "//b.com/y"), "http://b.com/y");
        assert_eq!(resolve_redirect("https://a.com/x", "//b.com/y"), "https://b.com/y");
        assert_eq!(resolve_redirect("https://a.com/x", "/y"), "https://a.com/y");
        // 裸相对按 RFC 3986 目录合并
        assert_eq!(resolve_redirect("https://a.com/dir/page", "y"), "https://a.com/dir/y");
        assert_eq!(resolve_redirect("https://a.com", "y"), "https://a.com/y");
    }

    #[test]
    fn ipv4_mapped_ipv6_blocked() {
        assert!(is_blocked_host("::ffff:10.0.0.5"));
        assert!(is_blocked_host("::ffff:127.0.0.1"));
        assert!(is_blocked_host("::ffff:169.254.169.254"));
        assert!(!is_blocked_host("::ffff:8.8.8.8"));
    }

    #[test]
    fn read_url_validator_rejects_intranet() {
        assert!(validate_read_url("http://127.0.0.1:8901/v1/health").is_err());
        assert!(validate_read_url("http://169.254.169.254/metadata").is_err());
        assert!(validate_read_url("https://www.example.com").is_ok());
    }
}
