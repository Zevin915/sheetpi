//! Phase A：xlsx 稀疏只读窗口。
//! 不解压/构建整个 JS 工作簿；按 worksheet XML 的 row 索引按范围读取。
use quick_xml::events::Event;
use quick_xml::Reader;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
#[cfg(unix)]
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::State;
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

/// 稀疏模式的解压文件统一放在这个目录下（系统临时目录里应用专属的一层）；
/// 每本书一个子目录，名为 sheetpi-sparse-<pid>-<随机数>，启动时按 pid 清掉上次异常退出留下的。
const TEMP_ROOT: &str = "sheetpi-sparse";
const TEMP_PREFIX: &str = "sheetpi-sparse-";

#[derive(Debug, Clone, Serialize)]
pub struct SparseSheet { pub name: String, pub rows: u64, pub cols: u64 }

#[derive(Debug, Clone, Serialize)]
pub struct SparseOpen { pub path: String, pub pivots: u32, pub sheets: Vec<SparseSheet>, pub elapsed_ms: u128 }

#[derive(Debug, Serialize)]
pub struct SparseRange {
    pub start_row: u32,
    pub start_col: u32,
    pub rows: u32,
    pub cols: u32,
    pub values: Vec<Vec<Option<String>>>,
}

pub struct SparseBook {
    pub pivots: u32,
    pub sheets: Vec<SparseSheet>,
    pub files: HashMap<String, PathBuf>,
    pub members: HashMap<String, String>,
    pub offsets: HashMap<String, Vec<(u32, u64, u64)>>, // row(1-based), start, end
    pub shared: Vec<String>,
    pub temp_dir: PathBuf,
}

#[derive(Default)]
pub struct SparseCache(pub Mutex<HashMap<String, SparseBook>>);

/// 解码 XML 实体：`&amp;` `&lt;` `&gt;` `&quot;` `&apos;` 以及数字实体 `&#65;` `&#x41;`。
/// 不认识的实体原样保留。用于属性值；正文里的实体由解析器拆成单独的事件，见 `entity_text`。
fn xml_text(v: &str) -> String {
    if !v.contains('&') { return v.to_string(); }
    let mut out = String::with_capacity(v.len());
    let mut rest = v;
    while let Some(p) = rest.find('&') {
        out.push_str(&rest[..p]);
        rest = &rest[p..];
        // `&` 后面最远到 &#x10FFFF; 的分号为止；再往后找不到分号就不是实体
        let end = rest[1..].bytes().take(12).position(|b| b == b';');
        match end.and_then(|e| entity_text(&rest[1..e + 1])) {
            Some(text) => { out.push_str(&text); rest = &rest[end.unwrap() + 2..]; }
            None => { out.push('&'); rest = &rest[1..]; }
        }
    }
    out.push_str(rest);
    out
}

/// 实体名（`&` 和 `;` 之间的部分）对应的文本：五个预定义实体，或数字实体 `&#65;` / `&#x41;`。
/// 不是这几种时返回 None。
fn entity_text(name: &str) -> Option<Cow<'_, str>> {
    match name {
        "amp" => Some(Cow::Borrowed("&")),
        "lt" => Some(Cow::Borrowed("<")),
        "gt" => Some(Cow::Borrowed(">")),
        "quot" => Some(Cow::Borrowed("\"")),
        "apos" => Some(Cow::Borrowed("'")),
        _ => char_ref(name).map(|c| Cow::Owned(c.to_string())),
    }
}

/// 数字实体 `&#65;` / `&#x41;`（x 大小写均可）。0 和非法码位不解码。
fn char_ref(name: &str) -> Option<char> {
    let n = name.strip_prefix('#')?;
    let (digits, radix) = match n.strip_prefix(['x', 'X']) { Some(d) => (d, 16), None => (n, 10) };
    let code = u32::from_str_radix(digits, radix).ok()?;
    char::from_u32(code).filter(|c| *c != '\0')
}

/// 起始标签里某个属性的值（属性名前面必须是空白，值用单引号或双引号）。
fn attr_value<'a>(tag: &'a str, key: &str) -> Option<&'a str> {
    let bytes = tag.as_bytes();
    let mut from = 0usize;
    while let Some(p) = tag[from..].find(key).map(|p| p + from) {
        let before_ws = p > 0 && bytes[p - 1].is_ascii_whitespace();
        if before_ws {
            if let Some(v) = tag[p + key.len()..].strip_prefix('=') {
                if let Some(q) = v.chars().next().filter(|c| *c == '"' || *c == '\'') {
                    let v = &v[q.len_utf8()..];
                    if let Some(end) = v.find(q) { return Some(&v[..end]); }
                }
            }
        }
        from = p + key.len().max(1);
    }
    None
}

/// 起始标签 `>` 的位置（属性值里的 `>` 不算）。标签还没读全时返回 None。
fn tag_end(tag: &[u8]) -> Option<usize> {
    let mut quote: Option<u8> = None;
    for (i, b) in tag.iter().enumerate() {
        match quote {
            Some(q) => if *b == q { quote = None; },
            None => match b {
                b'"' | b'\'' => quote = Some(*b),
                b'>' => return Some(i),
                _ => {}
            },
        }
    }
    None
}

/// zip 条目是否透视表定义（`xl/pivotTables/*.xml`）。只看路径，不读内容。
fn is_pivot_table_part(name: &str) -> bool {
    let name = name.trim_start_matches('/');
    name.strip_prefix("xl/pivotTables/").is_some_and(|rest| !rest.is_empty() && !rest.contains('/') && rest.ends_with(".xml"))
}

/// zip 条目是否透视缓存定义（`xl/pivotCache/pivotCacheDefinition*.xml`）。
fn is_pivot_cache_definition_part(name: &str) -> bool {
    let name = name.trim_start_matches('/');
    name.strip_prefix("xl/pivotCache/pivotCacheDefinition").is_some_and(|rest| !rest.contains('/') && rest.ends_with(".xml"))
}

/// 起始标签里属性值的字节区间（值本身，不含引号）。
fn attr_value_span(tag: &str, key: &str) -> Option<(usize, usize)> {
    let bytes = tag.as_bytes();
    let mut from = 0usize;
    while let Some(p) = tag[from..].find(key).map(|p| p + from) {
        if p > 0 && bytes[p - 1].is_ascii_whitespace() {
            let after = &tag[p + key.len()..];
            if let Some(v) = after.strip_prefix('=') {
                let eq_end = p + key.len() + 1;
                let q_len = v.len() - v.trim_start().len();
                let v2 = &v[q_len..];
                if let Some(q) = v2.chars().next().filter(|c| *c == '"' || *c == '\'') {
                    let vstart = eq_end + q_len + q.len_utf8();
                    if let Some(rel) = v2[q.len_utf8()..].find(q) {
                        return Some((vstart, vstart + rel));
                    }
                }
            }
        }
        from = p + key.len().max(1);
    }
    None
}

/// 给根标签 `<pivotCacheDefinition …>` 打 `refreshOnLoad="1"`：已有该属性就改写其值，没有就在标签末尾补上。
/// 只动第一个匹配的根标签（跳过 XML 声明/注释/DOCTYPE），其它内容原样保留；认不出根标签时原样返回。
fn patch_refresh_on_load(xml: &str) -> String {
    let mut pos = 0usize;
    loop {
        let Some(lt) = xml[pos..].find('<') else { return xml.to_string() };
        let start = pos + lt;
        if xml[start..].starts_with("<!--") {
            match xml[start + 4..].find("-->") { Some(e) => { pos = start + 4 + e + 3; continue; } None => return xml.to_string() }
        }
        if xml[start..].starts_with("<?") {
            match xml[start + 2..].find("?>") { Some(e) => { pos = start + 2 + e + 2; continue; } None => return xml.to_string() }
        }
        if xml[start..].starts_with("<!") {
            match xml[start..].find('>') { Some(e) => { pos = start + e + 1; continue; } None => return xml.to_string() }
        }
        let Some(gt) = tag_end(&xml.as_bytes()[start..]) else { return xml.to_string() };
        let end = start + gt + 1;
        let head = &xml[start + 1..end];
        let local = head.split(|c: char| c.is_ascii_whitespace() || c == '>' || c == '/').next().unwrap_or("");
        let local = local.rsplit(':').next().unwrap_or(local);
        if local == "pivotCacheDefinition" {
            let tag_str = &xml[start..end];
            let new_tag = if let Some((vs, ve)) = attr_value_span(tag_str, "refreshOnLoad") {
                format!("{}{}{}", &tag_str[..vs], "1", &tag_str[ve..])
            } else if let Some(body) = tag_str.strip_suffix("/>") {
                let trimmed = body.trim_end();
                let ws = &body[trimmed.len()..];
                format!("{trimmed} refreshOnLoad=\"1\"{ws}/>")
            } else if let Some(body) = tag_str.strip_suffix('>') {
                format!("{body} refreshOnLoad=\"1\">")
            } else {
                return xml.to_string();
            };
            return format!("{}{}{}", &xml[..start], new_tag, &xml[end..]);
        }
        return xml.to_string();
    }
}

fn col_index(a1: &str) -> Option<u32> {
    let letters: String = a1.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
    if letters.is_empty() { return None; }
    let mut n: u32 = 0;
    for ch in letters.to_ascii_uppercase().bytes() { n = n * 26 + (ch - b'A' + 1) as u32; }
    Some(n.saturating_sub(1))
}

fn row_index(a1: &str) -> Option<u32> {
    let num: String = a1.chars().skip_while(|c| c.is_ascii_alphabetic()).filter(|c| c.is_ascii_digit()).collect();
    num.parse::<u32>().ok().and_then(|n| n.checked_sub(1))
}

fn parse_sheet_paths(path: &str) -> Result<(Vec<(String, String)>, ZipArchive<File>), String> {
    let file = File::open(path).map_err(|e| format!("打开文件失败：{e}"))?;
    let mut zip = ZipArchive::new(file).map_err(|e| format!("ZIP 失败：{e}"))?;
    let wb = {
        let mut f = zip.by_name("xl/workbook.xml").map_err(|e| format!("workbook.xml：{e}"))?;
        let mut s = String::new();
        f.read_to_string(&mut s).map_err(|e| e.to_string())?;
        s
    };
    let rels = {
        let mut f = zip.by_name("xl/_rels/workbook.xml.rels").map_err(|e| format!("workbook rels：{e}"))?;
        let mut s = String::new();
        f.read_to_string(&mut s).map_err(|e| e.to_string())?;
        s
    };
    let mut rel_map = HashMap::new();
    let mut r = Reader::from_str(&rels);
    let mut buf = Vec::new();
    loop {
        match r.read_event_into(&mut buf) {
            Ok(Event::Empty(e)) | Ok(Event::Start(e)) if e.name().as_ref() == "Relationship" => {
                let id = e.attributes().flatten().find(|a| a.key.as_ref() == "Id").map(|a| xml_text(&a.value));
                let target = e.attributes().flatten().find(|a| a.key.as_ref() == "Target").map(|a| xml_text(&a.value));
                if let (Some(id), Some(target)) = (id, target) { rel_map.insert(id, target); }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("workbook rels 解析失败：{e}")),
            _ => {}
        }
        buf.clear();
    }
    let mut out = Vec::new();
    let mut r = Reader::from_str(&wb);
    let mut buf = Vec::new();
    loop {
        match r.read_event_into(&mut buf) {
            Ok(Event::Empty(e)) | Ok(Event::Start(e)) if e.name().as_ref() == "sheet" => {
                let name = e.attributes().flatten().find(|a| a.key.as_ref() == "name").map(|a| xml_text(&a.value));
                let rid = e.attributes().flatten().find(|a| a.key.as_ref().ends_with("id")).map(|a| xml_text(&a.value));
                if let (Some(name), Some(rid)) = (name, rid) {
                    if let Some(target) = rel_map.get(&rid) {
                        let p = if target.starts_with('/') { target.trim_start_matches('/').to_string() }
                            else if target.starts_with("xl/") { target.clone() }
                            else { format!("xl/{target}") };
                        out.push((name, p));
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("workbook.xml 解析失败：{e}")),
            _ => {}
        }
        buf.clear();
    }
    Ok((out, zip))
}

fn parse_shared_strings(zip: &mut ZipArchive<File>) -> Vec<String> {
    let mut out = Vec::new();
    let mut f = match zip.by_name("xl/sharedStrings.xml") { Ok(f) => f, Err(_) => return out };
    let mut xml = String::new();
    if f.read_to_string(&mut xml).is_err() { return out; }
    let mut reader = Reader::from_str(&xml);
    let mut buf = Vec::new();
    let mut in_si = false;
    let mut cur = String::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) if e.name().as_ref() == "si" => { in_si = true; cur.clear(); }
            Ok(Event::End(e)) if e.name().as_ref() == "si" => { in_si = false; out.push(std::mem::take(&mut cur)); }
            Ok(Event::Start(e)) if in_si && e.name().as_ref() == "t" => {}
            Ok(Event::Text(e)) if in_si => cur.push_str(&xml_text(e.as_ref())),
            Ok(Event::CData(e)) if in_si => cur.push_str(&xml_text(e.as_ref())),
            // 正文里的实体（&amp; &#65; …）被解析器拆成单独的事件：解码后接上，否则会被丢掉
            Ok(Event::GeneralRef(e)) if in_si => cur.push_str(&entity_text(&e).unwrap_or_default()),
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    out
}

fn sheet_dimension(path: &Path) -> (u64, u64) {
    let mut f = match File::open(path) { Ok(f) => f, Err(_) => return (0, 0) };
    let mut buf = vec![0u8; 4096];
    let n = f.read(&mut buf).unwrap_or(0);
    let s = String::from_utf8_lossy(&buf[..n]);
    if let Some(p) = s.find("<dimension") {
        let tail = &s[p..];
        if let Some(rp) = tail.find("ref=\"") {
            let rest = &tail[rp + 5..];
            if let Some(end) = rest.find('"') {
                let refs = &rest[..end];
                if let Some((_a, b)) = refs.split_once(':') {
                    // 用结束单元格的列/行作为尺寸（A1:H20001 => 20001×8）
                    let col = col_index(b).unwrap_or(0) + 1;
                    let row = row_index(b).unwrap_or(0) + 1;
                    return (row as u64, col as u64);
                }
            }
        }
    }
    (0, 0)
}

/// `<row …>` 起始标签里的行号（r 属性）。没有 r、或者标签被截断还看不到，返回 None。
fn row_attr(tag: &[u8]) -> Option<u32> {
    let end = tag_end(tag).map(|i| i + 1).unwrap_or(tag.len());
    attr_value(String::from_utf8_lossy(&tag[..end]).as_ref(), "r").and_then(|v| v.trim().parse().ok())
}

fn build_offsets(path: &Path) -> Vec<(u32, u64, u64)> {
    let mut out = Vec::new();
    let mut f = match File::open(path) { Ok(f) => f, Err(_) => return out };
    let mut buf = vec![0u8; 1 << 20];
    let mut last_row = 0u32;
    // 上一块没处理完的尾巴（可能是一颗跨在块边界上的 <row 标签）和它在文件里的偏移。
    // 这样每块只往下扫一遍，不会因为回退重扫把耗时间变成行数的平方。
    let mut pending = Vec::<u8>::new();
    let mut pending_at = 0u64;
    loop {
        let n = match f.read(&mut buf) { Ok(0) => break, Ok(n) => n, Err(_) => break };
        pending.extend_from_slice(&buf[..n]);
        let mut i = 0usize;
        while i + 4 <= pending.len() {
            // 后面必须跟空白或 > /：<rowBreaks 之类不是行
            if &pending[i..i + 4] == b"<row" {
                match pending.get(i + 4) {
                    // `<row` 正好落在块尾：后面的字符还没读到，等下一块再判断（不能把 < 丢掉）
                    None => break,
                    Some(b' ') | Some(b'\t') | Some(b'\r') | Some(b'\n') | Some(b'>') | Some(b'/') => {}
                    _ => { i += 1; continue; }
                }
                // 起始标签要完整读到 > 才能确定行号；没读完就留到下一块，绝不能丢
                let Some(gt) = tag_end(&pending[i..]) else { break };
                let row = match row_attr(&pending[i..=i + gt]) {
                    Some(r) => r,
                    // 省略 r 的行：行号接在上一行之后（ECMA-376 18.3.1.80）
                    None => last_row.saturating_add(1),
                };
                if out.last().map(|x: &(u32, u64, u64)| x.0) != Some(row) {
                    out.push((row, pending_at + i as u64, 0));
                }
                last_row = row;
                i += 4;
            } else { i += 1; }
        }
        pending.drain(..i);
        pending_at += i as u64;
    }
    // 结束位置
    let file_len = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    for i in 0..out.len() {
        out[i].2 = if i + 1 < out.len() { out[i + 1].1 } else { file_len };
    }
    out
}

/// 解压根目录：系统临时目录下应用专属的一层。
fn temp_root() -> PathBuf { std::env::temp_dir().join(TEMP_ROOT) }

/// 给一本书在 `root` 下新建解压目录（sheetpi-sparse-<pid>-<随机数>）。
fn make_temp_dir_in(root: &Path) -> Result<PathBuf, String> {
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let name = format!("{TEMP_PREFIX}{}-{nonce}", std::process::id());
    let dir = root.join(&name);
    if fs::create_dir_all(&dir).is_ok() { return Ok(dir); }
    // 应用专属目录建不了（例如多用户共用的 /tmp 已被别的用户占用）：退回系统临时目录
    let dir = std::env::temp_dir().join(&name);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn load_book(path: &str) -> Result<SparseBook, String> { load_book_in(path, &temp_root()) }

fn load_book_in(path: &str, root: &Path) -> Result<SparseBook, String> {
    let temp_dir = make_temp_dir_in(root)?;
    // 中途失败时还没有 SparseBook 来负责清理，这里自己删
    let book = load_book_into(path, &temp_dir);
    if book.is_err() { let _ = fs::remove_dir_all(&temp_dir); }
    book
}

fn load_book_into(path: &str, temp_dir: &Path) -> Result<SparseBook, String> {
    let t = Instant::now();
    let (sheets_meta, mut zip) = parse_sheet_paths(path)?;
    let shared = parse_shared_strings(&mut zip);
    let mut sheets = Vec::new();
    let mut files = HashMap::new();
    let mut members = HashMap::new();
    let mut offsets = HashMap::new();
    for (idx, (name, member)) in sheets_meta.iter().enumerate() {
        let out = temp_dir.join(format!("sheet{idx}.xml"));
        {
            let mut src = zip.by_name(member).map_err(|e| format!("{name} 不存在：{e}"))?;
            let mut dst = File::create(&out).map_err(|e| e.to_string())?;
            std::io::copy(&mut src, &mut dst).map_err(|e| e.to_string())?;
        }
        let (rows, cols) = sheet_dimension(&out);
        sheets.push(SparseSheet { name: name.clone(), rows, cols });
        offsets.insert(name.clone(), build_offsets(&out));
        files.insert(name.clone(), out);
        members.insert(name.clone(), member.clone());
    }
    let pivots = zip.file_names().filter_map(|n| n.ok()).filter(|n| is_pivot_table_part(n)).count() as u32;
    eprintln!("[sparse] open {} sheets ({} pivots) in {}ms", sheets.len(), pivots, t.elapsed().as_millis());
    Ok(SparseBook { pivots, sheets, files, members, offsets, shared, temp_dir: temp_dir.to_path_buf() })
}

/// 清掉异常退出留下的解压目录。只动 `dir` 下名为 sheetpi-sparse-<pid>-… 的目录，
/// 且那个进程必须已经不在；其它名字、还在运行的进程（包括自己）的一律不碰。
/// `dir` 传解压根目录；旧版本直接建在系统临时目录下，所以那里也要扫一遍。
pub fn cleanup_stale_in(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let Some(rest) = name.to_str().and_then(|n| n.strip_prefix(TEMP_PREFIX)) else { continue };
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if digits.is_empty() || !rest[digits.len()..].starts_with('-') { continue; }
        let Ok(pid) = digits.parse::<u32>() else { continue };
        if pid == std::process::id() { continue; }
        let stale = match process_alive(pid) {
            Some(alive) => !alive,
            // 查不了进程（非 Unix，或系统里没有 kill 命令）：超过一天没动过的视为残留
            None => fs::metadata(&path).and_then(|m| m.modified()).ok().is_some_and(older_than_day),
        };
        if stale { let _ = fs::remove_dir_all(&path); }
    }
}

/// 应用启动时调用：清掉上次异常退出留下的解压目录（后台线程，不拖慢启动）。
pub fn cleanup_stale() {
    cleanup_stale_in(&temp_root());
    cleanup_stale_in(&std::env::temp_dir());
}

/// 进程是否还在：Unix 下用 `kill -0`。查不了返回 None。
fn process_alive(pid: u32) -> Option<bool> {
    #[cfg(unix)]
    {
        let status = Command::new("kill").arg("-0").arg(pid.to_string())
            .stdout(Stdio::null()).stderr(Stdio::null()).status().ok()?;
        Some(status.success())
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        None
    }
}

fn older_than_day(t: SystemTime) -> bool {
    SystemTime::now().duration_since(t).map(|age| age > Duration::from_secs(24 * 3600)).unwrap_or(false)
}

/// 退出前调用：丢掉所有书（它们的 Drop 会删掉各自的解压目录）。
/// macOS 上事件循环结束后直接 process::exit，托管状态不会被析构，所以要在退出事件里显式清。
pub fn release_all(app: &tauri::AppHandle) {
    use tauri::Manager;
    let Some(state) = app.try_state::<SparseCache>() else { return };
    if let Ok(mut guard) = state.0.lock() { guard.clear(); }
}

fn cell_value(raw: &str, t: Option<&str>, shared: &[String], inline: Option<&str>) -> Option<String> {
    match t {
        Some("s") => raw.parse::<usize>().ok().and_then(|i| shared.get(i).cloned()),
        Some("inlineStr") => inline.map(|s| s.to_string()),
        Some("b") => Some(if raw == "1" { "TRUE".into() } else { "FALSE".into() }),
        _ => if raw.is_empty() { inline.map(|s| s.to_string()) } else { Some(raw.to_string()) },
    }
}

fn parse_row_segment(seg: &[u8], shared: &[String], want_cols: std::ops::RangeInclusive<u32>) -> (u32, HashMap<u32, Option<String>>) {
    let mut reader = Reader::from_reader(seg);
    reader.config_mut().check_end_names = false;
    let mut buf = Vec::new();
    let mut row_no = 0u32;
    let mut out = HashMap::new();
    let mut cur_col: Option<u32> = None;
    let mut next_col = 0u32; // 没有 r 的单元格接在这一行上一格的后面（ECMA-376 18.3.1.4）
    let mut cur_t: Option<String> = None;
    let mut cur_v = String::new();
    let mut inline: Option<String> = None;
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) if e.name().as_ref() == "row" => {
                row_no = e.attributes().flatten().find(|a| a.key.as_ref() == "r").and_then(|a| xml_text(&a.value).parse().ok()).unwrap_or(0);
                next_col = 0;
            }
            Ok(Event::Start(e)) if e.name().as_ref() == "c" => {
                let cell_ref = e.attributes().flatten().find(|a| a.key.as_ref() == "r").map(|a| xml_text(&a.value)).unwrap_or_default();
                let col = col_index(&cell_ref).unwrap_or(next_col);
                cur_col = Some(col);
                next_col = col.saturating_add(1);
                cur_t = e.attributes().flatten().find(|a| a.key.as_ref() == "t").map(|a| xml_text(&a.value));
                cur_v.clear(); inline = None;
            }
            Ok(Event::Start(e)) if e.name().as_ref() == "v" => {}
            Ok(Event::Text(e)) if cur_col.is_some() => {
                if cur_t.as_deref() == Some("inlineStr") { inline.get_or_insert_with(String::new).push_str(&xml_text(e.as_ref())); }
                else if !matches!(e.as_ref(), "") { cur_v.push_str(&xml_text(e.as_ref())); }
            }
            // 正文里的实体（&amp; &#65; …）被解析器拆成单独的事件：解码后接上，否则会被丢掉
            Ok(Event::GeneralRef(e)) if cur_col.is_some() => {
                let text = entity_text(&e).unwrap_or_default();
                if cur_t.as_deref() == Some("inlineStr") { inline.get_or_insert_with(String::new).push_str(&text); }
                else { cur_v.push_str(&text); }
            }
            Ok(Event::Start(e)) if e.name().as_ref() == "t" && cur_col.is_some() => {}
            Ok(Event::End(e)) if e.name().as_ref() == "c" => {
                if let Some(c) = cur_col.take() {
                    if want_cols.contains(&c) {
                        let v = cell_value(&cur_v, cur_t.as_deref(), shared, inline.as_deref());
                        out.insert(c, v);
                    }
                }
                cur_t = None; inline = None; cur_v.clear();
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    (row_no, out)
}

pub fn sparse_open_info(path: &str, cache: &SparseCache) -> Result<SparseOpen, String> {
    let t = Instant::now();
    let mut guard = cache.0.lock().map_err(|_| "稀疏缓存锁失败")?;
    if !guard.contains_key(path) {
        guard.insert(path.to_string(), load_book(path)?);
    }
    let b = guard.get(path).ok_or("稀疏缓存缺失")?;
    Ok(SparseOpen { path: path.to_string(), pivots: b.pivots, sheets: b.sheets.clone(), elapsed_ms: t.elapsed().as_millis() })
}

#[tauri::command]
pub fn sparse_open(path: String, state: State<'_, SparseCache>) -> Result<SparseOpen, String> {
    sparse_open_info(&path, &state)
}

#[tauri::command]
pub fn sparse_range(path: String, sheet: String, start_row: u32, start_col: u32, rows: u32, cols: u32, state: State<'_, SparseCache>) -> Result<SparseRange, String> {
    let mut guard = state.0.lock().map_err(|_| "稀疏缓存锁失败")?;
    if !guard.contains_key(&path) {
        guard.insert(path.clone(), load_book(&path)?);
    }
    let b = guard.get(&path).ok_or("稀疏缓存缺失")?;
    let offs = b.offsets.get(&sheet).ok_or("工作表不存在")?;
    let file = b.files.get(&sheet).ok_or("工作表文件缺失")?;
    let rows = rows.clamp(1, 2000) as u32;
    let cols = cols.clamp(1, 500) as u32;
    let mut values = vec![vec![None; cols as usize]; rows as usize];
    let mut f = File::open(file).map_err(|e| e.to_string())?;
    let end_row = start_row.saturating_add(rows);
    for (row, ss, se) in offs {
        if *row == 0 || *row <= start_row || *row > end_row { continue; }
        let len = se.saturating_sub(*ss) as usize;
        if len == 0 || len > 30_000_000 { continue; }
        let mut seg = vec![0u8; len];
        f.seek(SeekFrom::Start(*ss)).map_err(|e| e.to_string())?;
        f.read_exact(&mut seg).map_err(|e| e.to_string())?;
        let (_, cells) = parse_row_segment(&seg, &b.shared, start_col..=start_col.saturating_add(cols - 1));
        let ri = (row - 1 - start_row) as usize;
        if ri >= values.len() { continue; }
        for (c, v) in cells {
            if c >= start_col && c < start_col + cols && v.is_some() {
                values[ri][(c - start_col) as usize] = v;
            }
        }
    }
    Ok(SparseRange { start_row, start_col, rows, cols, values })
}

impl Drop for SparseBook {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.temp_dir);
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct SparseEdit { pub row: u32, pub col: u32, pub value: Option<String> }

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn cell_xml(row: u32, col: u32, value: &Option<String>, style: Option<&str>) -> String {
    let r = format!("{}{}", crate::sparse::col_name(col), row);
    let s_attr = style.map(|s| format!(" s=\"{}\"", xml_escape(s))).unwrap_or_default();
    match value {
        None | Some(_) if matches!(value, None) => format!("<c r=\"{r}\"{s_attr}/>"),
        Some(v) => {
            if let Ok(_) = v.parse::<f64>() {
                format!("<c r=\"{r}\"{s_attr}><v>{}</v></c>", xml_escape(v))
            } else {
                format!("<c r=\"{r}\"{s_attr} t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>", xml_escape(v))
            }
        }
        _ => format!("<c r=\"{r}\"{s_attr}/>"),
    }
}

fn col_name(mut n: u32) -> String {
    let mut s = String::new();
    n += 1;
    while n > 0 {
        let r = (n - 1) % 26;
        s.insert(0, (b'A' + r as u8) as char);
        n = (n - 1) / 26;
    }
    s
}

/// 行里有不带 r 的单元格时，按出现顺序给它们补上 r（这一行第一个在第 1 列，其余接在上一格后面）。
/// 补成显式坐标之后 patch_row 才能按列找到原来的格子，也不会写出同一列的两个单元格。不用补时返回 None。
fn explicit_cell_refs(seg: &str, row: u32) -> Option<String> {
    let re = regex::Regex::new(r#"<c\b[^>]*>"#).unwrap();
    if !re.captures_iter(seg).any(|c| attr_value(&c[0], "r").is_none()) { return None; }
    let mut next_col = 0u32;
    Some(re.replace_all(seg, |caps: &regex::Captures| {
        let tag = &caps[0];
        let col = attr_value(tag, "r").and_then(col_index).unwrap_or(next_col);
        next_col = col.saturating_add(1);
        match attr_value(tag, "r") {
            Some(_) => tag.to_string(),
            None => format!("<c r=\"{}{}\"{}", col_name(col), row, &tag[2..]),
        }
    }).into_owned())
}

fn patch_row(seg: &str, edits: &[SparseEdit]) -> String {
    let re = regex::Regex::new(r#"<c\b[^>]*\br="([A-Za-z]+)(\d+)"[^>]*(?:/>|[^>]*>[\s\S]*?</c>)"#).unwrap();
    // 单元格不带 r 的行：先补成显式坐标，下面才能按列定位
    let explicit = explicit_cell_refs(seg, edits[0].row);
    let seg: &str = explicit.as_deref().unwrap_or(seg);
    let mut by_col: HashMap<u32, &SparseEdit> = HashMap::new();
    for e in edits { by_col.insert(e.col, e); }
    let mut out = String::with_capacity(seg.len() + edits.len() * 40);
    let mut last = 0usize;
    for caps in re.captures_iter(seg) {
        let m = caps.get(0).unwrap();
        let col = col_index(&caps[1]).unwrap_or(u32::MAX);
        if let Some(e) = by_col.get(&col) {
            out.push_str(&seg[last..m.start()]);
            let tag = m.as_str();
            let style = regex::Regex::new(r#"\bs="([^"]+)""#).ok().and_then(|r| r.captures(tag).map(|c| c[1].to_string()));
            out.push_str(&cell_xml(e.row, e.col, &e.value, style.as_deref()));
            last = m.end();
        }
    }
    out.push_str(&seg[last..]);
    // 对原本不存在的单元格追加到 </row> 前（Excel 通常接受；列顺序由写入顺序决定）
    let missing: Vec<&SparseEdit> = edits.iter().filter(|e| {
        !re.captures_iter(seg).any(|c| col_index(&c[1]) == Some(e.col))
    }).collect();
    if !missing.is_empty() {
        let mut add = String::new();
        for e in missing {
            add.push_str(&cell_xml(e.row, e.col, &e.value, None));
        }
        if let Some(pos) = out.rfind("</row>") {
            out.insert_str(pos, &add);
        } else {
            // 自闭合的空行（<row r="5" …/>，没有 </row>）：改成成对标签，单元格放在中间。
            // 单元格不能直接接在它后面，那样会落到 row 外面。
            let self_closing = tag_end(out.as_bytes()).filter(|gt| *gt > 0 && out.as_bytes()[*gt - 1] == b'/');
            if let Some(gt) = self_closing {
                out.replace_range(gt - 1..gt + 1, &format!(">{add}</row>"));
            } else {
                out.push_str(&add);
            }
        }
    }
    out
}

/// 文件里没有的行写成的 XML：<row r="N"> 加上按列排好的单元格。
fn new_row_xml(edits: &[SparseEdit]) -> String {
    let mut es: Vec<&SparseEdit> = edits.iter().collect();
    es.sort_by_key(|e| e.col);
    let mut s = format!("<row r=\"{}\">", es[0].row);
    for e in es { s.push_str(&cell_xml(e.row, e.col, &e.value, None)); }
    s.push_str("</row>");
    s
}

/// 把 src 里 [cursor, to) 的内容原样写到 dst，并把 cursor 推到 to。
fn copy_until(src: &mut File, dst: &mut File, cursor: &mut u64, to: u64) -> Result<(), String> {
    let mut left = to.checked_sub(*cursor).ok_or("行索引错乱")?;
    src.seek(SeekFrom::Start(*cursor)).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 1 << 20];
    while left > 0 {
        let n = left.min(buf.len() as u64) as usize;
        src.read_exact(&mut buf[..n]).map_err(|e| e.to_string())?;
        dst.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        left -= n as u64;
    }
    *cursor = to;
    Ok(())
}

/// 从 from 开始，找 needles 里最早出现的那个；返回 (位置, needles 下标)，同一位置取下标小的。
fn find_first(src: &mut File, from: u64, needles: &[&[u8]]) -> Result<Option<(u64, usize)>, String> {
    src.seek(SeekFrom::Start(from)).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 1 << 20];
    let keep_max = needles.iter().map(|n| n.len().saturating_sub(1)).max().unwrap_or(0);
    let mut data: Vec<u8> = Vec::new(); // 上一块结尾没比对过的几字节 + 这一块
    let mut pos = from;                 // data[0] 的文件偏移
    loop {
        let n = src.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 { return Ok(None); }
        data.extend_from_slice(&buf[..n]);
        let mut best: Option<(usize, usize)> = None;
        for (idx, needle) in needles.iter().enumerate() {
            if data.len() < needle.len() { continue; }
            if let Some(p) = data.windows(needle.len()).position(|w| w == *needle) {
                if best.is_none_or(|(bp, _)| p < bp) { best = Some((p, idx)); }
            }
        }
        if let Some((p, idx)) = best { return Ok(Some((pos + p as u64, idx))); }
        let keep = keep_max.min(data.len());
        data.drain(..data.len() - keep);
        pos += n as u64;
    }
}

/// 从 from 开始找 needle 第一次出现的位置；找不到返回 None。
fn find_from(src: &mut File, from: u64, needle: &[u8]) -> Result<Option<u64>, String> {
    Ok(find_first(src, from, &[needle])?.map(|(p, _)| p))
}

/// 行号比文件里所有行都大的新行：接在 sheetData 的末尾。
fn append_rows(src: &mut File, dst: &mut File, cursor: &mut u64, rows: &[(u32, String)]) -> Result<(), String> {
    let mut xml = String::new();
    for (_, r) in rows { xml.push_str(r); }
    if let Some(p) = find_from(src, *cursor, b"</sheetData>")? {
        copy_until(src, dst, cursor, p)?;
        return dst.write_all(xml.as_bytes()).map_err(|e| e.to_string());
    }
    // 空表没有 </sheetData>：<sheetData/> 自闭合，改成成对标签
    let missing = || "找不到 sheetData 的结尾，无法写入新行".to_string();
    let p = find_from(src, 0, b"<sheetData")?.ok_or_else(missing)?;
    let mut tag = [0u8; 64];
    src.seek(SeekFrom::Start(p)).map_err(|e| e.to_string())?;
    let n = src.read(&mut tag).map_err(|e| e.to_string())?;
    // 起始标签的第一个 > 前面必须是 /，否则它不是自闭合的（文件被截断或损坏）
    let gt = tag[..n].iter().position(|b| *b == b'>').filter(|gt| *gt > 0 && tag[*gt - 1] == b'/').ok_or_else(missing)?;
    copy_until(src, dst, cursor, p + gt as u64 - 1)?;
    dst.write_all(format!(">{xml}</sheetData>").as_bytes()).map_err(|e| e.to_string())?;
    *cursor = p + gt as u64 + 1;
    Ok(())
}

/// 解析 dimension 的引用：`A1`、`A1:C10`、`$A$1:$C$10` -> (最小行, 最小列, 最大行, 最大列)。
/// 行号 1 基、列号 0 基，反向范围会归一。认不出来返回 None。
fn parse_range(refs: &str) -> Option<(u32, u32, u32, u32)> {
    let clean = refs.trim().replace('$', "");
    let (a, b) = match clean.split_once(':') { Some((a, b)) => (a, b), None => (clean.as_str(), clean.as_str()) };
    let (r1, c1) = (row_index(a)? + 1, col_index(a)?);
    let (r2, c2) = (row_index(b)? + 1, col_index(b)?);
    Some((r1.min(r2), c1.min(c2), r1.max(r2), c1.max(c2)))
}

/// 原有范围 ∪ 这次写入的单元格，得到新的 dimension 引用（如 A1:D5）。没有范围时返回 None。
/// 只清空的编辑（value 为 None）不扩大范围：空单元格不算“已用”。
fn expanded_dimension<'a, I>(existing: Option<(u32, u32, u32, u32)>, edits: I) -> Option<String>
where
    I: IntoIterator<Item = &'a SparseEdit>,
{
    let mut acc = existing;
    for e in edits.into_iter().filter(|e| e.value.is_some()) {
        acc = Some(match acc {
            Some((r1, c1, r2, c2)) => (r1.min(e.row), c1.min(e.col), r2.max(e.row), c2.max(e.col)),
            None => (e.row, e.col, e.row, e.col),
        });
    }
    acc.map(|(r1, c1, r2, c2)| format!("{}{}:{}{}", col_name(c1), r1, col_name(c2), r2))
}

/// 工作表 XML 里的 dimension 元素：返回 (元素起点, 元素终点, ref 原文)。
/// 没有 dimension 返回 None（调用方可以按架构顺序补一个）；认不出元素结束/带命名空间前缀时报错（调用方跳过更新，不动原文件）。
fn find_dimension(file: &mut File) -> Result<Option<(u64, u64, Option<String>)>, String> {
    // dimension 在架构顺序里排在 sheetData 之前：扫到 sheetData / worksheet 结束就不用再往后找
    let needles: [&[u8]; 4] = [b"<dimension", b":dimension", b"<sheetData", b"</worksheet>"];
    let Some((start, which)) = find_first(file, 0, &needles)? else { return Ok(None) };
    match which {
        0 => {}
        // 带命名空间前缀的 <x:dimension>：不去动它，也不补第二个（两个 dimension 不合规）
        1 => return Err("工作表里有带前缀的 dimension 元素".into()),
        // 先碰到 sheetData / worksheet 结束：这份工作表没有 dimension
        _ => return Ok(None),
    }
    let mut buf = [0u8; 1024];
    file.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
    let n = file.read(&mut buf).map_err(|e| e.to_string())?;
    let head = &buf[..n];
    let gt = tag_end(head).ok_or("dimension 起始标签不完整")?;
    let tag = String::from_utf8_lossy(&head[..=gt]).to_string();
    let end = if head[..gt].ends_with(b"/") {
        start + gt as u64 + 1
    } else {
        // <dimension ref="…"></dimension> 的成对写法
        let (close, _) = find_first(file, start + gt as u64 + 1, &[b"</dimension>"])?.ok_or("dimension 缺少结束标签")?;
        close + b"</dimension>".len() as u64
    };
    Ok(Some((start, end, attr_value(&tag, "ref").map(|s| s.to_string()))))
}

/// 工作表里实际有值的单元格的外框（1 基行 / 0 基列）。只在工作表没有 dimension 时用，成本是一次顺序读。
fn used_range(file: &Path, offs: &[(u32, u64, u64)], shared: &[String]) -> Option<(u32, u32, u32, u32)> {
    let mut f = File::open(file).ok()?;
    let mut acc: Option<(u32, u32, u32, u32)> = None;
    for (row, start, end) in offs {
        let len = end.saturating_sub(*start) as usize;
        if len == 0 || len > 30_000_000 { continue; }
        let mut seg = vec![0u8; len];
        f.seek(SeekFrom::Start(*start)).ok()?;
        f.read_exact(&mut seg).ok()?;
        let (_, cells) = parse_row_segment(&seg, shared, 0..=16_383);
        for (col, v) in cells {
            if v.is_none() { continue; }
            acc = Some(match acc {
                Some((r1, c1, r2, c2)) => (r1.min(*row), c1.min(col), r2.max(*row), c2.max(col)),
                None => (*row, col, *row, col),
            });
        }
    }
    acc
}

/// 把工作表 XML 的 dimension 更新成“原有范围 ∪ 这次写入的单元格”。
/// 没有 dimension 时按架构顺序（sheetPr?, dimension?, sheetViews?, sheetFormatPr?, cols?, sheetData…）补一个，
/// 原有范围取 `used_if_missing`（工作表里实际有值的单元格外框）。
/// 认不出可插位置或元素异常时不改（dimension 是可选的，宁可不更新也不写出非法 XML）。
fn update_dimension<F>(patch_file: &Path, edits: &[SparseEdit], used_if_missing: F) -> Result<(), String>
where
    F: FnOnce() -> Option<(u32, u32, u32, u32)>,
{
    // 只清空/没有写入时不用动 dimension
    if !edits.iter().any(|e| e.value.is_some()) { return Ok(()); }
    let mut src = File::open(patch_file).map_err(|e| e.to_string())?;
    let found = match find_dimension(&mut src) {
        Ok(found) => found,
        Err(e) => { eprintln!("[sparse] 跳过 dimension 更新：{e}"); return Ok(()); }
    };
    let existing = found
        .as_ref()
        .and_then(|(_, _, refs)| refs.as_deref().and_then(parse_range))
        .or_else(used_if_missing);
    let Some(new_ref) = expanded_dimension(existing, edits) else { return Ok(()) };
    let element = format!(r#"<dimension ref="{new_ref}"/>"#);
    let out_path = patch_file.with_extension("dim.xml");
    let mut dst = File::create(&out_path).map_err(|e| e.to_string())?;
    let mut cursor = 0u64;
    match found {
        Some((start, end, _)) => {
            copy_until(&mut src, &mut dst, &mut cursor, start)?;
            dst.write_all(element.as_bytes()).map_err(|e| e.to_string())?;
            cursor = end;
        }
        None => {
            // 插在这些节点里最靠前的那个之前，保证 dimension 排在 sheetViews/sheetFormatPr/cols/sheetData 前面
            let anchors: [&[u8]; 5] = [b"<sheetViews", b"<sheetFormatPr", b"<cols", b"<sheetData", b"</worksheet>"];
            let Some((pos, _)) = find_first(&mut src, 0, &anchors)? else { return Ok(()) };
            copy_until(&mut src, &mut dst, &mut cursor, pos)?;
            dst.write_all(element.as_bytes()).map_err(|e| e.to_string())?;
        }
    }
    src.seek(SeekFrom::Start(cursor)).map_err(|e| e.to_string())?;
    std::io::copy(&mut src, &mut dst).map_err(|e| e.to_string())?;
    drop(dst);
    drop(src); // Windows 上不能替换还开着的文件
    fs::rename(&out_path, patch_file).map_err(|e| format!("替换 {}: {e}", patch_file.display()))
}

#[tauri::command]
pub fn sparse_save(path: String, sheet: String, edits: Vec<SparseEdit>, output: String, state: State<'_, SparseCache>) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "稀疏缓存锁失败")?;
    if !guard.contains_key(&path) {
        guard.insert(path.clone(), load_book(&path)?);
    }
    let b = guard.get(&path).ok_or("稀疏缓存缺失")?;
    save_patched(&path, &sheet, edits, &output, b)?;
    if output == path {
        // 文件已变：丢弃旧缓存，下一次 range 重新读取保存后的 xlsx
        guard.remove(&path);
    }
    Ok(())
}

fn save_patched(path: &str, sheet: &str, edits: Vec<SparseEdit>, output: &str, b: &SparseBook) -> Result<(), String> {
    let member = b.members.get(sheet).ok_or("工作表不存在")?.clone();
    let source = b.files.get(sheet).ok_or("工作表文件缺失")?.clone();
    let offs = b.offsets.get(sheet).ok_or("行索引缺失")?.clone();
    let mut by_row: HashMap<u32, Vec<SparseEdit>> = HashMap::new();
    for e in edits {
        // Excel 的行号 1–1048576、列号 1–16384（XFD）：越界的内容写进去 Excel 会拒开整个文件，宁可报错
        if e.row == 0 || e.row > 1_048_576 {
            return Err(format!("行号 {} 超出 Excel 的范围（1–1048576），未保存", e.row));
        }
        if e.col >= 16_384 {
            return Err(format!("列号 {} 超出 Excel 的范围（1–16384），未保存", e.col + 1));
        }
        // 同一格改多次只留最后一次，避免写出重复的 <c>
        let row = by_row.entry(e.row).or_default();
        match row.iter_mut().find(|p| p.col == e.col) {
            Some(prev) => *prev = e,
            None => row.push(e),
        }
    }
    // 文件里没有的行：新建 <row>，按行号从小到大插到第一个比它大的已有行之前（都插在 sheetData 里面）。
    // 一整行都是删除编辑（值全为 None）时不新建空行。
    let existing: std::collections::HashSet<u32> = offs.iter().map(|(n, _, _)| *n).collect();
    let mut new_rows: Vec<(u32, String)> = by_row.iter()
        .filter(|(row, es)| !existing.contains(row) && es.iter().any(|e| e.value.is_some()))
        .map(|(row, es)| (*row, new_row_xml(es)))
        .collect();
    new_rows.sort_by_key(|(row, _)| *row);
    let patch_file = b.temp_dir.join("patched.xml");
    {
        let mut src = File::open(&source).map_err(|e| e.to_string())?;
        let mut dst = File::create(&patch_file).map_err(|e| e.to_string())?;
        let mut cursor = 0u64;
        for (row, start, end) in &offs {
            while new_rows.first().is_some_and(|(n, _)| *n < *row) {
                copy_until(&mut src, &mut dst, &mut cursor, *start)?;
                let (_, xml) = new_rows.remove(0);
                dst.write_all(xml.as_bytes()).map_err(|e| e.to_string())?;
            }
            if !by_row.contains_key(row) { continue; }
            let mut before = vec![0u8; (*start - cursor) as usize];
            src.seek(SeekFrom::Start(cursor)).map_err(|e| e.to_string())?;
            src.read_exact(&mut before).map_err(|e| e.to_string())?;
            dst.write_all(&before).map_err(|e| e.to_string())?;
            let mut seg = vec![0u8; (*end - *start) as usize];
            src.seek(SeekFrom::Start(*start)).map_err(|e| e.to_string())?;
            src.read_exact(&mut seg).map_err(|e| e.to_string())?;
            let text = String::from_utf8_lossy(&seg);
            let patched = patch_row(&text, by_row.get(row).unwrap());
            dst.write_all(patched.as_bytes()).map_err(|e| e.to_string())?;
            cursor = *end;
        }
        // 剩下的新行行号比文件里所有行都大
        if !new_rows.is_empty() { append_rows(&mut src, &mut dst, &mut cursor, &new_rows)?; }
        src.seek(SeekFrom::Start(cursor)).map_err(|e| e.to_string())?;
        std::io::copy(&mut src, &mut dst).map_err(|e| e.to_string())?;
    }
    // 有些工具按 dimension 判断已用范围：把原有范围和新写入的单元格取外框写回去
    let written: Vec<SparseEdit> = by_row.values().flatten().cloned().collect();
    let has_edits = !by_row.is_empty();
    update_dimension(&patch_file, &written, || used_range(&source, &offs, &b.shared))?;
    // 生成新 zip：目标 worksheet 替换，其他条目原样复制
    let tmp = format!("{}.sheetpi.tmp", output);
    let staged = (|| -> Result<(), String> {
        let mut zin = ZipArchive::new(File::open(path).map_err(|e| format!("open source zip {path}: {e}"))?).map_err(|e| format!("read source zip {path}: {e}"))?;
        let mut zout = ZipWriter::new(File::create(&tmp).map_err(|e| format!("create tmp {tmp}: {e}"))?);
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for i in 0..zin.len() {
            let mut entry = zin.by_index(i).map_err(|e| e.to_string())?;
            let name = entry.name().map_err(|e| e.to_string())?.to_string();
            if entry.is_dir() { zout.add_directory(name, opts).map_err(|e| e.to_string())?; continue; }
            zout.start_file(name.clone(), opts).map_err(|e| e.to_string())?;
            if name == member {
                let mut f = File::open(&patch_file).map_err(|e| e.to_string())?;
                std::io::copy(&mut f, &mut zout).map_err(|e| e.to_string())?;
            } else if has_edits && is_pivot_cache_definition_part(&name) {
                let mut xml = String::new();
                entry.read_to_string(&mut xml).map_err(|e| e.to_string())?;
                let patched = patch_refresh_on_load(&xml);
                zout.write_all(patched.as_bytes()).map_err(|e| e.to_string())?;
            } else {
                std::io::copy(&mut entry, &mut zout).map_err(|e| e.to_string())?;
            }
        }
        zout.finish().map_err(|e| e.to_string())?;
        Ok(())
    })();
    if let Err(e) = staged {
        // 半成品不能留下来（前端按“保存成功/失败”提示，留下 .tmp 会让下次保存撞上奇怪的内容）
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    fs::rename(&tmp, &output).map_err(|e| format!("rename {tmp} -> {output}: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::path::PathBuf;

    fn fixture() -> PathBuf { PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../public/test-assets/big.xlsx") }

    #[test]
    #[ignore = "手动：SHEETPI_SPARSE_FILE=/path/to.xlsx cargo test sparse_external -- --ignored --nocapture"]
    fn sparse_external() {
        let p = std::env::var("SHEETPI_SPARSE_FILE").expect("设置 SHEETPI_SPARSE_FILE");
        let t = Instant::now();
        let b = load_book(&p).expect("sparse load");
        eprintln!("sparse open: {:?} in {}ms", b.sheets, t.elapsed().as_millis());
        let sh = &b.sheets[0];
        let offs = &b.offsets[&sh.name];
        let file = &b.files[&sh.name];
        let (_, ss, se) = offs.iter().find(|(r, _, _)| *r == 2).expect("row2");
        let mut seg = vec![0u8; (*se - *ss) as usize];
        let mut f = File::open(file).unwrap(); f.seek(SeekFrom::Start(*ss)).unwrap(); f.read_exact(&mut seg).unwrap();
        let (row, cells) = parse_row_segment(&seg, &b.shared, 0..=sh.cols as u32 - 1);
        assert_eq!(row, 2);
        assert!(!cells.is_empty());
        eprintln!("row2 cells={} first={:?}", cells.len(), cells.get(&0));
    }

    #[test]
    fn sparse_patch_preserves_other_rows() {
        use calamine::{open_workbook_auto, Reader};
        let p = fixture().to_string_lossy().to_string();
        let b = load_book(&p).expect("load");
        let out = std::env::temp_dir().join("sheetpi-sparse-save-test.xlsx");
        save_patched(&p, "大数据", vec![SparseEdit { row: 2, col: 1, value: Some("项目X".into()) }], out.to_string_lossy().as_ref(), &b).expect("save");
        let mut wb = open_workbook_auto(&out).expect("open saved");
        let range = wb.worksheet_range("大数据").expect("sheet");
        assert_eq!(range.get((1, 1)).map(|v| v.to_string()), Some("项目X".into()));
        assert_eq!(range.get((2, 1)).map(|v| v.to_string()), Some("项目2".into()));
        let _ = std::fs::remove_file(&out);
    }

    #[test]
    fn sparse_reads_header_and_first_rows() {
        let p = fixture().to_string_lossy().to_string();
        let b = load_book(&p).expect("sparse load");
        assert_eq!(b.sheets[0].name, "大数据");
        assert_eq!(b.sheets[0].rows, 20001);
        assert_eq!(b.sheets[0].cols, 8);
        // 通过命令逻辑不可直接 State；用内部逻辑读第 1 行
        let offs = &b.offsets["大数据"];
        let file = &b.files["大数据"];
        let (_, ss, se) = offs.iter().find(|(r, _, _)| *r == 2).unwrap();
        let mut seg = vec![0u8; (*se - *ss) as usize];
        let mut f = File::open(file).unwrap(); f.seek(SeekFrom::Start(*ss)).unwrap(); f.read_exact(&mut seg).unwrap();
        let (row, cells) = parse_row_segment(&seg, &b.shared, 0..=7);
        assert_eq!(row, 2);
        assert_eq!(cells.get(&1).cloned().flatten().as_deref(), Some("项目1"));
    }

    // ---- 6.1 / 6.2 的回归测试 ----

    /// 测试用临时目录，离开作用域时整个删掉。
    struct TestDir(PathBuf);
    impl TestDir {
        fn new(tag: &str) -> Self {
            let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let p = std::env::temp_dir().join(format!("sheetpi-sparse-test-{tag}-{}-{nonce}", std::process::id()));
            fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        fn join(&self, name: impl AsRef<Path>) -> PathBuf { self.0.join(name) }
    }
    impl Drop for TestDir {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
    }

    const NS: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

    fn edit(row: u32, col: u32, value: &str) -> SparseEdit { SparseEdit { row, col, value: Some(value.to_string()) } }

    /// 用给的工作表 XML 组一个单表 xlsx（Sheet1），返回路径。
    fn build_xlsx(dir: &TestDir, sheet_xml: &str, shared: &[&str]) -> String {
        let path = dir.join("book.xlsx");
        let mut z = ZipWriter::new(File::create(&path).unwrap());
        let opts = SimpleFileOptions::default();
        let mut put = |name: &str, body: String| {
            z.start_file(name, opts).unwrap();
            z.write_all(body.as_bytes()).unwrap();
        };
        put("[Content_Types].xml", format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>"#));
        put("_rels/.rels", format!(r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>"#));
        put("xl/workbook.xml", format!(r#"<workbook xmlns="{NS}" xmlns:r="{REL}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>"#));
        put("xl/_rels/workbook.xml.rels", format!(r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#));
        let items: String = shared.iter().map(|s| format!("<si><t>{s}</t></si>")).collect();
        put("xl/sharedStrings.xml", format!(r#"<sst xmlns="{NS}" count="{}" uniqueCount="{}">{items}</sst>"#, shared.len(), shared.len()));
        put("xl/worksheets/sheet1.xml", format!(r#"<worksheet xmlns="{NS}">{sheet_xml}</worksheet>"#));
        z.finish().unwrap();
        path.to_string_lossy().to_string()
    }

    fn sheet_xml(xlsx: &str) -> String {
        let mut z = ZipArchive::new(File::open(xlsx).unwrap()).unwrap();
        let mut s = String::new();
        z.by_name("xl/worksheets/sheet1.xml").unwrap().read_to_string(&mut s).unwrap();
        s
    }

    /// 用稀疏读取逻辑把文件读回来：行号(1 基) -> 列号(0 基) -> 值。
    fn read_back(xlsx: &str, root: &Path) -> BTreeMap<u32, BTreeMap<u32, String>> {
        let b = load_book_in(xlsx, root).expect("reload saved");
        let mut f = File::open(&b.files["Sheet1"]).unwrap();
        let mut out = BTreeMap::new();
        for (row, ss, se) in &b.offsets["Sheet1"] {
            let mut seg = vec![0u8; (*se - *ss) as usize];
            f.seek(SeekFrom::Start(*ss)).unwrap();
            f.read_exact(&mut seg).unwrap();
            let (_, cells) = parse_row_segment(&seg, &b.shared, 0..=63);
            out.insert(*row, cells.into_iter().filter_map(|(c, v)| v.map(|v| (c, v))).collect());
        }
        out
    }

    /// 交给真正的 xlsx 读取库（calamine）读：0 基 (行, 列) -> 值。
    fn calamine_cells(xlsx: &str) -> HashMap<(usize, usize), String> {
        use calamine::{open_workbook_auto, Reader};
        let mut wb = open_workbook_auto(xlsx).expect("calamine 能打开保存后的文件");
        let range = wb.worksheet_range("Sheet1").expect("sheet");
        range.cells().filter(|(_, _, v)| **v != calamine::Data::Empty)
            .map(|(r, c, v)| ((r, c), v.to_string())).collect()
    }

    fn cells(pairs: &[(u32, &str)]) -> BTreeMap<u32, String> {
        pairs.iter().map(|(c, v)| (*c, v.to_string())).collect()
    }

    #[test]
    fn xml_text_decodes_entities() {
        assert_eq!(xml_text("a&amp;b&lt;c&gt;d&quot;e&apos;f&#65;&#x42;&#X43;"), "a&b<c>d\"e'fABC");
        assert_eq!(xml_text("&#x4e2d;&#25991;"), "中文");
        // 不认识的实体、没有分号的 &、非法码位：原样保留
        assert_eq!(xml_text("&nbsp;&ybary&#x110000;&#0;&"), "&nbsp;&ybary&#x110000;&#0;&");
        assert_eq!(xml_text("plain 中文 100%"), "plain 中文 100%");
    }

    #[test]
    fn build_offsets_numbers_rows_without_r_in_order() {
        let dir = TestDir::new("offsets");
        // 第 2 行、第 6、7 行省略了 r：行号接在上一行之后；r 不在第一个、后面还有别的属性也要认
        let xml = concat!(
            "<worksheet><sheetData>",
            r#"<row r="1"><c r="A1"><v>h</v></c></row>"#,
            r#"<row><c><v>2</v></c></row>"#,
            r#"<row r="5"><c r="A5"><v>5</v></c></row>"#,
            r#"<row><c><v>6</v></c></row><row><c><v>7</v></c></row>"#,
            r#"<row spans="1:8" ht="30" customHeight="1" r="9"><c r="A9"><v>9</v></c></row>"#,
            "</sheetData><rowBreaks count=\"1\" manualBreakCount=\"1\"><brk id=\"3\" max=\"16383\" man=\"1\"/></rowBreaks></worksheet>",
        );
        let path = dir.join("sheet1.xml");
        fs::write(&path, xml).unwrap();
        let offs = build_offsets(&path);
        let rows: Vec<u32> = offs.iter().map(|(r, _, _)| *r).collect();
        assert_eq!(rows, [1, 2, 5, 6, 7, 9], "<rowBreaks 不是行，不能被算进去");
        for i in 0..offs.len() {
            assert_eq!(&xml.as_bytes()[offs[i].1 as usize..offs[i].1 as usize + 4], b"<row");
            assert_eq!(offs[i].2, if i + 1 < offs.len() { offs[i + 1].1 } else { xml.len() as u64 });
        }
    }

    #[test]
    fn build_offsets_is_stable_across_read_chunk_boundaries() {
        const L: usize = 72;         // 每行的字节数
        const ROWS: u32 = 30_000;    // 约 2.1MB，跨过两个 1MB 的读取块
        let dir = TestDir::new("chunks");
        // 1MB 边界落在行内不同位置：行首、<row 中间、<row 之后 > 之前、标签之后、行中间、行尾
        for offset in [0usize, 2, 4, 5, 20, L - 1] {
            let mut xml = String::from("<worksheet><sheetData>");
            let base = xml.len();
            let pad = ((1 << 20) + L * 10 - offset - base) % L;
            xml.push_str(&" ".repeat(pad));
            for n in 1..=ROWS {
                let d = n.to_string();
                // 奇数行带 r，偶数行不带；两种标签都补成 16 字节，整行 72 字节
                let tag = if n % 2 == 1 { format!("<row r=\"{d}\"{}>", " ".repeat(6 - d.len())) } else { format!("<row{}>", " ".repeat(11)) };
                xml.push_str(&tag);
                xml.push_str(&format!("<c><v>{d}</v></c>{}</row>", " ".repeat(36 - d.len())));
            }
            let body = xml.len() - base - pad;
            xml.push_str("</sheetData></worksheet>");
            assert_eq!((body / ROWS as usize, body % ROWS as usize), (L, 0));
            let path = dir.join(format!("sheet-{offset}.xml"));
            fs::write(&path, &xml).unwrap();
            let offs = build_offsets(&path);
            assert_eq!(offs.len(), ROWS as usize, "offset={offset}: 行数不对（漏行或重复）");
            for (i, (row, start, end)) in offs.iter().enumerate() {
                assert_eq!(*row, i as u32 + 1, "offset={offset}: 第 {i} 个行号不对");
                assert_eq!(&xml.as_bytes()[*start as usize..*start as usize + 4], b"<row", "offset={offset}: 起点不在 <row 上");
                assert_eq!(*end, offs.get(i + 1).map(|x| x.1).unwrap_or(xml.len() as u64));
            }
        }
    }

    #[test]
    fn parse_row_segment_reads_cells_without_r() {
        let seg = br#"<row><c><v>1</v></c><c><v>2</v></c><c r="E5"><v>5</v></c><c><v>6</v></c></row>"#;
        let (_, cells) = parse_row_segment(seg, &[], 0..=63);
        let get = |c: u32| cells.get(&c).cloned().flatten();
        assert_eq!(get(0).as_deref(), Some("1"));
        assert_eq!(get(1).as_deref(), Some("2"));
        assert_eq!(get(4).as_deref(), Some("5"));
        assert_eq!(get(5).as_deref(), Some("6"));
        assert_eq!(cells.len(), 4);
    }

    #[test]
    fn sparse_read_decodes_entities_and_numbers_implicit_rows() {
        let dir = TestDir::new("read");
        let root = dir.join("root");
        let shared = ["Tom &amp; Jerry", "&lt;b&gt;", "&#20013;&#x6587;", "a&quot;b"];
        let sheet = concat!(
            r#"<dimension ref="A1:D4"/><sheetData>"#,
            "\n",
            r#"<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>&lt;tag&gt; &amp; more</t></is></c><c r="C1" t="inlineStr"><is><t>&#20013;&#25991;</t></is></c><c r="D1"><v>1.5</v></c></row>"#,
            "\n",
            // 整行、整行的单元格都没有 r：第 2 行的 A、B、C
            r#"<row><c t="s"><v>2</v></c><c><v>2</v></c><c t="s"><v>1</v></c></row>"#,
            "\n",
            r#"<row r="4"><c r="B4" t="s"><v>3</v></c></row>"#,
            "\n</sheetData><rowBreaks count=\"1\" manualBreakCount=\"1\"><brk id=\"2\" max=\"16383\" man=\"1\"/></rowBreaks>",
        );
        let src = build_xlsx(&dir, sheet, &shared);
        let values = read_back(&src, &root);
        assert_eq!(values.keys().copied().collect::<Vec<_>>(), [1, 2, 4]);
        assert_eq!(values[&1], cells(&[(0, "Tom & Jerry"), (1, "<tag> & more"), (2, "中文"), (3, "1.5")]));
        assert_eq!(values[&2], cells(&[(0, "中文"), (1, "2"), (2, "<b>")]));
        assert_eq!(values[&4], cells(&[(1, "a\"b")]));
    }

    #[test]
    fn sparse_save_writes_rows_missing_from_file() {
        let dir = TestDir::new("insert");
        let root = dir.join("root");
        // 文件里只有第 1、3 行
        let sheet = concat!(
            r#"<dimension ref="A1:C3"/><sheetData>"#,
            r#"<row r="1"><c r="A1" t="inlineStr"><is><t>a1</t></is></c></row>"#,
            r#"<row r="3"><c r="A3" t="inlineStr"><is><t>a3</t></is></c></row>"#,
            "</sheetData><pageMargins left=\"0.7\" right=\"0.7\"/>",
        );
        let src = build_xlsx(&dir, sheet, &[]);
        let out = dir.join("saved.xlsx").to_string_lossy().to_string();
        let b = load_book_in(&src, &root).expect("load");
        let edits = vec![
            edit(1, 1, "b1"), // 已有的行、原来没有的列
            edit(2, 0, "new2"), // 文件里没有的行：夹在第 1、3 行之间
            edit(4, 1, "new4"), // 文件里没有的行：接在最后一行后面
            edit(6, 2, "new6"), // 再往后的空行
        ];
        save_patched(&src, "Sheet1", edits, &out, &b).expect("save");
        drop(b);

        let xml = sheet_xml(&out);
        let at = |needle: &str| xml.find(needle).unwrap_or_else(|| panic!("保存后的 XML 里没有 {needle}：{xml}"));
        for (earlier, later) in [
            ("<row r=\"1\"", "<row r=\"2\""),
            ("<row r=\"2\"", "<row r=\"3\""),
            ("<row r=\"3\"", "<row r=\"4\""),
            ("<row r=\"4\"", "<row r=\"6\""),
            ("<row r=\"6\"", "</sheetData>"),
            ("</sheetData>", "<pageMargins"),
        ] {
            assert!(at(earlier) < at(later), "顺序不对：{earlier} 应在 {later} 之前\n{xml}");
        }
        assert!(!xml.contains("<row r=\"5\""), "没有编辑的行不应被创建");

        // 每一条编辑都要能在保存后的文件里读到（前端提示的“已写回 N 个单元格”按编辑条数算）
        let values = read_back(&out, &root);
        assert_eq!(values.get(&1), Some(&cells(&[(0, "a1"), (1, "b1")])));
        assert_eq!(values.get(&2), Some(&cells(&[(0, "new2")])));
        assert_eq!(values.get(&3), Some(&cells(&[(0, "a3")])));
        assert_eq!(values.get(&4), Some(&cells(&[(1, "new4")])));
        assert_eq!(values.get(&5), None);
        assert_eq!(values.get(&6), Some(&cells(&[(2, "new6")])));
        assert_eq!(values.len(), 5);
        // 换一个读取库交叉核对
        let real = calamine_cells(&out);
        assert_eq!(real[&(0, 0)], "a1");
        assert_eq!(real[&(0, 1)], "b1");
        assert_eq!(real[&(1, 0)], "new2");
        assert_eq!(real[&(2, 0)], "a3");
        assert_eq!(real[&(3, 1)], "new4");
        assert_eq!(real[&(5, 2)], "new6");
        assert_eq!(real.len(), 6);
    }

    #[test]
    fn sparse_save_writes_into_empty_sheet() {
        let dir = TestDir::new("empty");
        let root = dir.join("root");
        let src = build_xlsx(&dir, r#"<dimension ref="A1"/><sheetData/><pageMargins/>"#, &[]);
        let out = dir.join("saved.xlsx").to_string_lossy().to_string();
        let b = load_book_in(&src, &root).expect("load");
        save_patched(&src, "Sheet1", vec![edit(2, 1, "y"), edit(1, 0, "x")], &out, &b).expect("save");
        drop(b);
        let xml = sheet_xml(&out);
        let want = concat!(
            r#"<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t xml:space="preserve">x</t></is></c></row>"#,
            r#"<row r="2"><c r="B2" t="inlineStr"><is><t xml:space="preserve">y</t></is></c></row></sheetData><pageMargins/>"#,
        );
        assert!(xml.contains(want), "{xml}");
        assert_eq!(calamine_cells(&out)[&(1, 1)], "y");
    }

    #[test]
    fn sparse_save_handles_self_closing_rows_and_cells_without_r() {
        let dir = TestDir::new("selfclose");
        let root = dir.join("root");
        let sheet = concat!(
            r#"<sheetData><row r="1" spans="1:2"/>"#,
            r#"<row r="2"><c><v>10</v></c><c><v>20</v></c></row>"#,
            r#"<row r="3"/></sheetData>"#,
        );
        let src = build_xlsx(&dir, sheet, &[]);
        let out = dir.join("saved.xlsx").to_string_lossy().to_string();
        let b = load_book_in(&src, &root).expect("load");
        save_patched(&src, "Sheet1", vec![edit(1, 1, "b1"), edit(2, 0, "edited"), edit(3, 0, "a3")], &out, &b).expect("save");
        drop(b);
        let xml = sheet_xml(&out);
        // 自闭合的空行：改成成对标签，单元格在 row 里面
        assert!(xml.contains(r#"<row r="1" spans="1:2"><c r="B1" t="inlineStr"><is><t xml:space="preserve">b1</t></is></c></row>"#), "{xml}");
        // 没有 r 的单元格：按原来的位置改，不会在同一列写出两个单元格；没改的那一格保持原值
        assert!(xml.contains(r#"<row r="2"><c r="A2" t="inlineStr"><is><t xml:space="preserve">edited</t></is></c><c r="B2"><v>20</v></c></row>"#), "{xml}");
        assert!(xml.contains(r#"<row r="3"><c r="A3" t="inlineStr"><is><t xml:space="preserve">a3</t></is></c></row>"#), "{xml}");
        let real = calamine_cells(&out);
        assert_eq!(real[&(0, 1)], "b1");
        assert_eq!(real[&(1, 0)], "edited");
        assert_eq!(real[&(1, 1)], "20");
        assert_eq!(real[&(2, 0)], "a3");
        assert_eq!(real.len(), 4);
    }

    #[test]
    fn sparse_save_fails_loudly_when_it_cannot_place_new_rows() {
        let dir = TestDir::new("truncated");
        let root = dir.join("root");
        // 没有 </sheetData>（文件被截断）：新行没有地方可放，必须报错而不是假装成功
        let src = build_xlsx(&dir, r#"<sheetData><row r="1"><c r="A1"><v>1</v></c></row>"#, &[]);
        let out = dir.join("saved.xlsx").to_string_lossy().to_string();
        let b = load_book_in(&src, &root).expect("load");
        let err = save_patched(&src, "Sheet1", vec![edit(5, 0, "x")], &out, &b).expect_err("应当报错");
        assert!(err.contains("sheetData"), "{err}");
        assert!(!Path::new(&out).exists(), "失败时不应留下输出文件");
    }

    #[test]
    fn sparse_temp_dir_lives_under_app_root_and_is_removed() {
        let dir = TestDir::new("tempdir");
        let root = dir.join("root");
        // 打开失败不留目录
        assert!(load_book_in("/nonexistent/sheetpi-missing.xlsx", &root).is_err());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        let b = load_book_in(&fixture().to_string_lossy(), &root).expect("load");
        // 真实文件：行索引一条不多、一条不少（每条都指着一个 <row）
        let xml = fs::read(&b.files["大数据"]).unwrap();
        assert_eq!(b.offsets["大数据"].len(), xml.windows(4).filter(|w| *w == b"<row").count());
        assert!(b.offsets["大数据"].windows(2).all(|p| p[0].1 < p[1].1));
        let temp = b.temp_dir.clone();
        assert_eq!(temp.parent(), Some(root.as_path()));
        assert!(temp.file_name().unwrap().to_str().unwrap().starts_with(&format!("{TEMP_PREFIX}{}-", std::process::id())), "{temp:?}");
        assert!(temp.is_dir());
        drop(b);
        assert!(!temp.exists(), "书被丢弃后解压目录应被删除");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        // 应用里实际用的根目录：系统临时目录下应用专属的一层
        assert_eq!(temp_root(), std::env::temp_dir().join("sheetpi-sparse"));
    }

    #[test]
    fn cleanup_ignores_names_it_does_not_own() {
        let dir = TestDir::new("stale-names");
        let keep = ["sheetpi-sparse", "sheetpi-sparse-test-x", "sheetpi-sparse-abc-1", "sheetpi-sparse-12", "other"];
        for name in keep {
            fs::create_dir_all(dir.join(name)).unwrap();
            fs::write(dir.join(name).join("sheet0.xml"), b"x").unwrap();
        }
        cleanup_stale_in(&dir.0);
        for name in keep {
            assert!(dir.join(name).is_dir(), "{name} 不应被删除");
        }
    }

    #[test]
    fn cleanup_falls_back_to_age_when_process_is_unknown() {
        let h = 3600;
        assert!(older_than_day(SystemTime::now() - Duration::from_secs(25 * h)));
        assert!(!older_than_day(SystemTime::now() - Duration::from_secs(23 * h)));
        assert!(!older_than_day(SystemTime::now() + Duration::from_secs(23 * h)));
    }

    #[cfg(unix)]
    #[test]
    fn cleanup_removes_dirs_of_exited_processes_only() {
        let dir = TestDir::new("stale-pid");
        // 起一个子进程并等它退出：这个 pid 已经被回收，kill -0 会失败
        let mut child = Command::new(std::env::current_exe().unwrap()).arg("--help").stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        let exited = child.id();
        child.wait().unwrap();
        assert_eq!(process_alive(exited), Some(false));
        assert_eq!(process_alive(std::process::id()), Some(true));

        let dead = dir.join(format!("{TEMP_PREFIX}{exited}-1"));
        let mine = dir.join(format!("{TEMP_PREFIX}{}-2", std::process::id()));
        for d in [&dead, &mine] {
            fs::create_dir_all(d).unwrap();
            fs::write(d.join("sheet0.xml"), b"x").unwrap();
        }
        cleanup_stale_in(&dir.0);
        assert!(!dead.exists(), "进程已经退出，它的解压目录应被清掉");
        assert!(mine.exists(), "还在运行的进程（包括自己）的目录不能动");
    }

    // ---- 行标签解析的边界情况 ----

    #[test]
    fn attr_value_handles_both_quote_styles_and_quoted_gt() {
        assert_eq!(attr_value(r#"<row r="3" spans="1:8">"#, "r"), Some("3"));
        assert_eq!(attr_value(r#"<row spans='1:8' r='4'>"#, "r"), Some("4"));
        assert_eq!(attr_value(r#"<row spans="1:8">"#, "r"), None);
        assert_eq!(attr_value(r#"<row customFormat="1">"#, "r"), None, "属性名里的 r 不是 r 属性");
        // 属性值里的 > 不是标签的结束
        assert_eq!(tag_end(br#"<row note="a>b" r="1">"#), Some(21));
        assert_eq!(row_attr(br#"<row note='a>b' r='12'>"#), Some(12));
    }

    #[test]
    fn build_offsets_reads_long_and_quoted_row_tags() {
        let dir = TestDir::new("longrow");
        // 起始标签超过 160 字节、属性值里还有 > 和单引号：行号仍要认对，后面的行不能丢
        let long = "x".repeat(200);
        let xml = format!(concat!(
            "<worksheet><sheetData>",
            r#"<row r="1"><c r="A1"><v>1</v></c></row>"#,
            r#"<row note="a > b" data='{}' r="7"><c r="A7"><v>7</v></c></row>"#,
            r#"<row note="a>b" r="9"><c r="A9"><v>9</v></c></row>"#,
            "</sheetData></worksheet>",
        ), long);
        assert!(xml.find(r#"<row note="a > b""#).unwrap() > 0);
        let path = dir.join("sheet1.xml");
        fs::write(&path, &xml).unwrap();
        let rows: Vec<u32> = build_offsets(&path).iter().map(|(r, _, _)| *r).collect();
        assert_eq!(rows, [1, 7, 9]);
    }

    #[test]
    fn build_offsets_keeps_row_tag_split_across_read_chunks() {
        let dir = TestDir::new("splitrow");
        let long = "y".repeat(200);
        let mut xml = String::from("<worksheet><sheetData>");
        xml.push_str(r#"<row r="1"><c r="A1"><v>1</v></c></row>"#);
        let head = format!(r#"<row note="{long}" r="2"><c r="A2"><v>2</v></c></row>"#);
        // 让第二行的起始标签正好跨在 1MB 的读取边界上
        let target = (1usize << 20) - 40;
        xml.push_str(&" ".repeat(target - xml.len()));
        xml.push_str(&head);
        xml.push_str(r#"<row r="3"><c r="A3"><v>3</v></c></row>"#);
        xml.push_str("</sheetData></worksheet>");
        let start = xml.find(r#"<row note="#).unwrap();
        assert!(start < (1 << 20) && start + head.find('>').unwrap() > (1 << 20), "标签没有跨块");
        let path = dir.join("sheet1.xml");
        fs::write(&path, &xml).unwrap();
        let rows: Vec<u32> = build_offsets(&path).iter().map(|(r, _, _)| *r).collect();
        assert_eq!(rows, [1, 2, 3], "跨块的行标签不能丢、也不能重复");
    }

    #[test]
    fn sparse_save_skips_rows_that_only_clear_cells() {
        let dir = TestDir::new("onlynone");
        let root = dir.join("root");
        let src = build_xlsx(&dir, r#"<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>"#, &[]);
        let out = dir.join("saved.xlsx").to_string_lossy().to_string();
        let b = load_book_in(&src, &root).expect("load");
        // 对文件里不存在的行发“清空”编辑（value 为 null）：没有要写的内容，不新建空行
        save_patched(&src, "Sheet1", vec![SparseEdit { row: 5, col: 0, value: None }], &out, &b).expect("save");
        drop(b);
        assert_eq!(sheet_xml(&out), sheet_xml(&src), "只清空不存在的行时，文件内容不应变化");
        assert!(!sheet_xml(&out).contains(r#"<row r="5""#));
    }

    #[test]
    fn sparse_save_rejects_cells_outside_excel_limits() {
        let dir = TestDir::new("limits");
        let root = dir.join("root");
        let src = build_xlsx(&dir, r#"<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>"#, &[]);
        let out = dir.join("saved.xlsx").to_string_lossy().to_string();
        let b = load_book_in(&src, &root).expect("load");
        let err = save_patched(&src, "Sheet1", vec![edit(1_048_577, 0, "x")], &out, &b).expect_err("行号越界应报错");
        assert!(err.contains("1048576"), "{err}");
        let err = save_patched(&src, "Sheet1", vec![edit(1, 16_384, "x")], &out, &b).expect_err("列号越界应报错");
        assert!(err.contains("16384"), "{err}");
        assert!(!Path::new(&out).exists(), "报错时不应写文件");
    }

    #[test]
    fn sparse_save_dedupes_repeated_cell_edits() {
        let dir = TestDir::new("dedupe");
        let root = dir.join("root");
        let src = build_xlsx(&dir, r#"<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>"#, &[]);
        let out = dir.join("saved.xlsx").to_string_lossy().to_string();
        let b = load_book_in(&src, &root).expect("load");
        save_patched(&src, "Sheet1", vec![edit(1, 0, "first"), edit(1, 0, "second")], &out, &b).expect("save");
        drop(b);
        let xml = sheet_xml(&out);
        assert_eq!(xml.matches(r#"<c r="A1""#).count(), 1, "同一列不能写出两个单元格：{xml}");
        assert!(xml.contains("second") && !xml.contains("first"));
        assert_eq!(read_back(&out, &root)[&1], cells(&[(0, "second")]));
    }

    // ---- dimension 更新 ----

    fn calamine_size(xlsx: &str) -> (usize, usize) {
        use calamine::Reader;
        let mut wb = calamine::open_workbook_auto(xlsx).expect("calamine 能打开");
        let range = wb.worksheet_range("Sheet1").expect("sheet");
        (range.height(), range.width())
    }

    #[test]
    fn parse_range_and_dimension_union() {
        assert_eq!(parse_range("A1"), Some((1, 0, 1, 0)));
        assert_eq!(parse_range("A1:C10"), Some((1, 0, 10, 2)));
        assert_eq!(parse_range("$A$1:$C$10"), Some((1, 0, 10, 2)));
        assert_eq!(parse_range("C10:A1"), Some((1, 0, 10, 2)), "反向范围要归一");
        assert_eq!(parse_range("bad"), None);
        let edits = vec![edit(5, 3, "x")];
        assert_eq!(expanded_dimension(parse_range("A1:C3"), &edits).as_deref(), Some("A1:D5"));
        assert_eq!(expanded_dimension(None, &edits).as_deref(), Some("D5:D5"));
        assert_eq!(expanded_dimension(None, &[]), None);
        assert_eq!(expanded_dimension(parse_range("A1:C10"), &[]).as_deref(), Some("A1:C10"));
    }

    #[test]
    fn sparse_save_expands_dimension_for_appended_rows() {
        let dir = TestDir::new("dim-append");
        let root = dir.join("root");
        let sheet = concat!(
            r#"<dimension ref="A1:B3"/><sheetData>"#,
            r#"<row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c></row>"#,
            r#"<row r="3"><c r="A3"><v>3</v></c></row>"#,
            r#"</sheetData><pageMargins left="0.7"/>"#,
        );
        let src = build_xlsx(&dir, sheet, &[]);
        let out = dir.join("saved.xlsx").to_string_lossy().to_string();
        let b = load_book_in(&src, &root).expect("load");
        save_patched(&src, "Sheet1", vec![edit(5, 3, "new")], &out, &b).expect("save");
        drop(b);
        let xml = sheet_xml(&out);
        assert_eq!(xml.matches("<dimension").count(), 1, "只应有一个 dimension：{xml}");
        assert!(xml.contains(r#"<dimension ref="A1:D5"/>"#), "追加行后 dimension 要扩到 D5：{xml}");
        assert_eq!(calamine_size(&out), (5, 4), "calamine 读回的行列数");
        assert_eq!(calamine_cells(&out)[&(4, 3)], "new");
    }

    #[test]
    fn sparse_save_keeps_dimension_when_inserting_inside_range() {
        let dir = TestDir::new("dim-middle");
        let root = dir.join("root");
        // 成对写法的 dimension；第 3 行插进已有范围内，外框不变
        let sheet = concat!(
            r#"<dimension ref="A1:C6"></dimension><sheetData>"#,
            r#"<row r="1"><c r="A1"><v>1</v></c></row>"#,
            r#"<row r="6"><c r="C6"><v>6</v></c></row>"#,
            "</sheetData>",
        );
        let src = build_xlsx(&dir, sheet, &[]);
        let out = dir.join("saved.xlsx").to_string_lossy().to_string();
        let b = load_book_in(&src, &root).expect("load");
        save_patched(&src, "Sheet1", vec![edit(3, 1, "mid")], &out, &b).expect("save");
        drop(b);
        let xml = sheet_xml(&out);
        assert_eq!(xml.matches("<dimension").count(), 1);
        assert!(xml.contains(r#"<dimension ref="A1:C6"/>"#), "中间插入不改变外框：{xml}");
        assert!(!xml.contains("</dimension>"), "成对写法要被替换掉：{xml}");
        assert_eq!(calamine_size(&out), (6, 3));
        assert_eq!(calamine_cells(&out)[&(2, 1)], "mid");
    }

    #[test]
    fn sparse_save_adds_dimension_before_other_sheet_children() {
        let dir = TestDir::new("dim-missing");
        let root = dir.join("root");
        let sheet = concat!(
            r#"<sheetPr><tabColor rgb="FFFF0000"/></sheetPr>"#,
            r#"<sheetViews><sheetView workbookViewId="0"/></sheetViews>"#,
            r#"<cols><col min="1" max="1" width="12" customWidth="1"/></cols>"#,
            r#"<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>"#,
        );
        let src = build_xlsx(&dir, sheet, &[]);
        let out = dir.join("saved.xlsx").to_string_lossy().to_string();
        let b = load_book_in(&src, &root).expect("load");
        save_patched(&src, "Sheet1", vec![edit(3, 1, "x")], &out, &b).expect("save");
        drop(b);
        let xml = sheet_xml(&out);
        assert_eq!(xml.matches("<dimension").count(), 1, "要补且只补一个：{xml}");
        assert!(xml.contains(r#"<dimension ref="A1:B3"/>"#), "{xml}");
        let d = xml.find("<dimension").unwrap();
        assert!(d > xml.find("<worksheet").unwrap(), "要在 worksheet 里面");
        assert!(d > xml.find("</sheetPr>").unwrap(), "按架构顺序排在 sheetPr 之后");
        assert!(d < xml.find("<sheetViews").unwrap(), "按架构顺序排在 sheetViews 之前");
        assert!(d < xml.find("<cols").unwrap(), "排在 cols 之前");
        assert!(d < xml.find("<sheetData").unwrap(), "排在 sheetData 之前");
        assert_eq!(calamine_size(&out), (3, 2));
        assert_eq!(calamine_cells(&out)[&(2, 1)], "x");
    }

    #[test]
    fn sparse_save_adds_dimension_when_sheet_only_has_data() {
        let dir = TestDir::new("dim-empty-meta");
        let root = dir.join("root");
        let src = build_xlsx(&dir, r#"<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>"#, &[]);
        let out = dir.join("saved.xlsx").to_string_lossy().to_string();
        let b = load_book_in(&src, &root).expect("load");
        save_patched(&src, "Sheet1", vec![edit(2, 0, "y")], &out, &b).expect("save");
        drop(b);
        let xml = sheet_xml(&out);
        assert!(xml.contains(r#"<dimension ref="A1:A2"/>"#), "{xml}");
        let d = xml.find("<dimension").unwrap();
        assert!(d < xml.find("<sheetData").unwrap(), "dimension 要在 sheetData 之前：{xml}");
        assert_eq!(calamine_size(&out), (2, 1));
    }

    /// 往已经写好的 xlsx 里追加条目（模拟透视部件）。
    fn add_parts(xlsx: &str, parts: &[(&str, &str)]) -> String {
        let tmp = format!("{xlsx}.parts.tmp");
        let mut zin = ZipArchive::new(File::open(xlsx).unwrap()).unwrap();
        let mut zout = ZipWriter::new(File::create(&tmp).unwrap());
        let opts = SimpleFileOptions::default();
        for i in 0..zin.len() {
            let mut e = zin.by_index(i).unwrap();
            let name = e.name().unwrap().to_string();
            zout.start_file(name, opts).unwrap();
            std::io::copy(&mut e, &mut zout).unwrap();
        }
        for (name, body) in parts {
            zout.start_file(*name, opts).unwrap();
            zout.write_all(body.as_bytes()).unwrap();
        }
        zout.finish().unwrap();
        fs::rename(&tmp, xlsx).unwrap();
        xlsx.to_string()
    }

    fn zip_part(xlsx: &str, name: &str) -> Option<String> {
        let mut z = ZipArchive::new(File::open(xlsx).unwrap()).unwrap();
        let mut s = String::new();
        z.by_name(name).ok()?.read_to_string(&mut s).ok()?;
        Some(s)
    }

    fn zip_part_bytes(xlsx: &str, name: &str) -> Vec<u8> {
        let mut z = ZipArchive::new(File::open(xlsx).unwrap()).unwrap();
        let mut buf = Vec::new();
        z.by_name(name).unwrap().read_to_end(&mut buf).unwrap();
        buf
    }

    #[test]
    fn patch_refresh_on_load_adds_or_replaces_only_on_root() {
        let no_attr = r#"<?xml version="1.0" encoding="UTF-8"?><!-- c --><pivotCacheDefinition xmlns="x" saveData="0"><cacheSource refreshOnLoad="0"/></pivotCacheDefinition>"#;
        let out = patch_refresh_on_load(no_attr);
        assert!(out.starts_with(r#"<?xml version="1.0" encoding="UTF-8"?><!-- c --><pivotCacheDefinition xmlns="x" saveData="0" refreshOnLoad="1">"#), "{out}");
        assert!(out.contains(r#"<cacheSource refreshOnLoad="0"/>"#), "只动根标签：{out}");
        let has_attr = r#"<pivotCacheDefinition refreshOnLoad="0" saveData="0"/>"#;
        assert_eq!(patch_refresh_on_load(has_attr), r#"<pivotCacheDefinition refreshOnLoad="1" saveData="0"/>"#);
        let single = r#"<pivotCacheDefinition saveData='0' refreshOnLoad='0'/>"#;
        assert_eq!(patch_refresh_on_load(single), r#"<pivotCacheDefinition saveData='0' refreshOnLoad='1'/>"#);
        assert_eq!(patch_refresh_on_load("<other/>"), "<other/>");
    }

    #[test]
    fn sparse_pivot_parts_survive_save_and_cache_gets_refresh_on_load() {
        let dir = TestDir::new("pivot-save");
        let root = dir.join("root");
        let sheet = r#"<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>"#;
        let src = build_xlsx(&dir, sheet, &[]);
        let tpl = |name: &str| format!(r#"<pivotTableDefinition name="{name}" cacheId="1"/>"#);
        add_parts(&src, &[
            ("xl/pivotCache/pivotCacheDefinition1.xml", r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><pivotCacheDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" saveData="0"><cacheSource type="worksheet"><worksheetSource ref="A1:B2" sheet="Sheet1"/></cacheSource></pivotCacheDefinition>"#),
            ("xl/pivotTables/pivotTable1.xml", &tpl("T1")),
            ("xl/pivotTables/pivotTable2.xml", &tpl("T2")),
        ]);
        let cache = SparseCache::default();
        let info = sparse_open_info(&src, &cache).expect("sparse_open_info");
        assert_eq!(info.pivots, 2, "sparse_open 返回透视数（只数 xl/pivotTables/*.xml）");
        let b = load_book_in(&src, &root).expect("load");
        assert_eq!(b.pivots, 2, "只数 xl/pivotTables/*.xml");
        let out = dir.join("saved.xlsx").to_string_lossy().to_string();
        save_patched(&src, "Sheet1", vec![edit(2, 1, "x")], &out, &b).expect("save");
        drop(b);
        assert!(zip_part(&out, "xl/pivotTables/pivotTable1.xml").is_some(), "透视表部件保留");
        assert!(zip_part(&out, "xl/pivotTables/pivotTable2.xml").is_some(), "两张透视表都保留");
        let def = zip_part(&out, "xl/pivotCache/pivotCacheDefinition1.xml").expect("缓存定义保留");
        assert!(def.contains(r#"saveData="0" refreshOnLoad="1">"#), "根标签补 refreshOnLoad=1：{def}");
        assert_eq!(def.matches("refreshOnLoad").count(), 1);
        assert_eq!(sheet_xml(&out).contains(">x<"), true, "工作表改动照常写入");
        assert_eq!(calamine_cells(&out)[&(1, 1)], "x");
    }

    #[test]
    fn sparse_pivot_refresh_on_load_replaces_existing_and_skips_without_edits() {
        let dir = TestDir::new("pivot-replace");
        let root = dir.join("root");
        let sheet = r#"<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>"#;
        let src = build_xlsx(&dir, sheet, &[]);
        add_parts(&src, &[
            ("xl/pivotCache/pivotCacheDefinition1.xml", r#"<pivotCacheDefinition refreshOnLoad="0" saveData="0"><cacheSource type="worksheet"><worksheetSource ref="A1:B2" sheet="Sheet1"/></cacheSource></pivotCacheDefinition>"#),
            ("xl/pivotTables/pivotTable1.xml", r#"<pivotTableDefinition name="T1" cacheId="1"/>"#),
        ]);
        let b = load_book_in(&src, &root).expect("load");
        assert_eq!(b.pivots, 1);
        let out0 = dir.join("no-edit.xlsx").to_string_lossy().to_string();
        save_patched(&src, "Sheet1", vec![], &out0, &b).expect("save");
        let def0 = zip_part(&out0, "xl/pivotCache/pivotCacheDefinition1.xml").unwrap();
        assert!(def0.contains(r#"refreshOnLoad="0""#), "无编辑不补丁：{def0}");
        assert!(!def0.contains(r#"refreshOnLoad="1""#), "无编辑不补丁：{def0}");
        let out1 = dir.join("edited.xlsx").to_string_lossy().to_string();
        save_patched(&src, "Sheet1", vec![edit(2, 0, "y")], &out1, &b).expect("save");
        drop(b);
        let def1 = zip_part(&out1, "xl/pivotCache/pivotCacheDefinition1.xml").unwrap();
        assert!(def1.contains(r#"refreshOnLoad="1""#), "已有属性改写为 1：{def1}");
        assert!(!def1.contains(r#"refreshOnLoad="0""#), "{def1}");
        assert!(def1.contains(r#"saveData="0""#), "{def1}");
    }

    #[test]
    fn sparse_save_without_pivots_is_byte_identical_to_plain_copy() {
        let dir = TestDir::new("pivot-byte");
        let root = dir.join("root");
        let sheet = r#"<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>"#;
        let src = build_xlsx(&dir, sheet, &[]);
        let out = dir.join("saved.xlsx").to_string_lossy().to_string();
        let b = load_book_in(&src, &root).expect("load");
        assert_eq!(b.pivots, 0);
        save_patched(&src, "Sheet1", vec![edit(2, 1, "x")], &out, &b).expect("save");
        drop(b);
        // 旧行为：目标 worksheet 换成补丁后的内容，其余条目流式原样复制。按同样的顺序/选项重组一份，逐字节比对。
        let patched_sheet = zip_part_bytes(&out, "xl/worksheets/sheet1.xml");
        let legacy = dir.join("legacy.xlsx");
        {
            let mut zin = ZipArchive::new(File::open(&src).unwrap()).unwrap();
            let mut zout = ZipWriter::new(File::create(&legacy).unwrap());
            let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            for i in 0..zin.len() {
                let mut e = zin.by_index(i).unwrap();
                let name = e.name().unwrap().to_string();
                zout.start_file(name.clone(), opts).unwrap();
                if name == "xl/worksheets/sheet1.xml" {
                    zout.write_all(&patched_sheet).unwrap();
                } else {
                    std::io::copy(&mut e, &mut zout).unwrap();
                }
            }
            zout.finish().unwrap();
        }
        assert_eq!(fs::read(&out).unwrap(), fs::read(&legacy).unwrap(), "无透视文件输出应与改动前逐字节相同");
    }
}
