//! Phase A：xlsx 稀疏只读窗口。
//! 不解压/构建整个 JS 工作簿；按 worksheet XML 的 row 索引按范围读取。
use quick_xml::events::Event;
use quick_xml::Reader;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tauri::State;
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

#[derive(Debug, Clone, Serialize)]
pub struct SparseSheet { pub name: String, pub rows: u64, pub cols: u64 }

#[derive(Debug, Clone, Serialize)]
pub struct SparseOpen { pub path: String, pub sheets: Vec<SparseSheet>, pub elapsed_ms: u128 }

#[derive(Debug, Serialize)]
pub struct SparseRange {
    pub start_row: u32,
    pub start_col: u32,
    pub rows: u32,
    pub cols: u32,
    pub values: Vec<Vec<Option<String>>>,
}

pub struct SparseBook {
    pub sheets: Vec<SparseSheet>,
    pub files: HashMap<String, PathBuf>,
    pub members: HashMap<String, String>,
    pub offsets: HashMap<String, Vec<(u32, u64, u64)>>, // row(1-based), start, end
    pub shared: Vec<String>,
    pub temp_dir: PathBuf,
}

#[derive(Default)]
pub struct SparseCache(pub Mutex<HashMap<String, SparseBook>>);

fn xml_text(v: &str) -> String { v.to_string() }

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

fn build_offsets(path: &Path) -> Vec<(u32, u64, u64)> {
    let mut out = Vec::new();
    let mut f = match File::open(path) { Ok(f) => f, Err(_) => return out };
    let mut buf = vec![0u8; 1 << 20];
    let mut carry = Vec::<u8>::new();
    let mut base: u64 = 0;
    let mut last_global = 0u64;
    loop {
        let n = match f.read(&mut buf) { Ok(0) => break, Ok(n) => n, Err(_) => break };
        let mut data = Vec::with_capacity(carry.len() + n);
        data.extend_from_slice(&carry);
        data.extend_from_slice(&buf[..n]);
        let base_adj = base.saturating_sub(carry.len() as u64);
        let mut i = 0usize;
        while i + 4 <= data.len() {
            if &data[i..i + 4] == b"<row" {
                let tail = &data[i..(i + 160).min(data.len())];
                if let Some(rp) = tail.windows(3).position(|w| w == b"r=\"") {
                    let digits: Vec<u8> = tail[rp + 3..].iter().take_while(|c| c.is_ascii_digit()).copied().collect();
                    if let Ok(row) = String::from_utf8_lossy(&digits).parse::<u32>() {
                        let start = base_adj + i as u64;
                        if out.last().map(|x: &(u32, u64, u64)| x.0) != Some(row) {
                            out.push((row, start, 0));
                            last_global = start;
                        }
                    }
                }
                i += 4;
            } else { i += 1; }
        }
        carry = data[data.len().saturating_sub(160)..].to_vec();
        base += n as u64;
    }
    // 结束位置
    let file_len = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    for i in 0..out.len() {
        out[i].2 = if i + 1 < out.len() { out[i + 1].1 } else { file_len };
    }
    let _ = last_global;
    out
}

fn load_book(path: &str) -> Result<SparseBook, String> {
    let t = Instant::now();
    let (sheets_meta, mut zip) = parse_sheet_paths(path)?;
    let shared = parse_shared_strings(&mut zip);
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let temp_dir = std::env::temp_dir().join(format!("sheetx-sparse-{}-{}", std::process::id(), nonce));
    fs::create_dir_all(&temp_dir).map_err(|e| e.to_string())?;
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
    eprintln!("[sparse] open {} sheets in {}ms", sheets.len(), t.elapsed().as_millis());
    Ok(SparseBook { sheets, files, members, offsets, shared, temp_dir })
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
    let mut cur_t: Option<String> = None;
    let mut cur_v = String::new();
    let mut inline: Option<String> = None;
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) if e.name().as_ref() == "row" => {
                row_no = e.attributes().flatten().find(|a| a.key.as_ref() == "r").and_then(|a| xml_text(&a.value).parse().ok()).unwrap_or(0);
            }
            Ok(Event::Start(e)) if e.name().as_ref() == "c" => {
                let cell_ref = e.attributes().flatten().find(|a| a.key.as_ref() == "r").map(|a| xml_text(&a.value)).unwrap_or_default();
                cur_col = col_index(&cell_ref);
                cur_t = e.attributes().flatten().find(|a| a.key.as_ref() == "t").map(|a| xml_text(&a.value));
                cur_v.clear(); inline = None;
            }
            Ok(Event::Start(e)) if e.name().as_ref() == "v" => {}
            Ok(Event::Text(e)) if cur_col.is_some() => {
                if cur_t.as_deref() == Some("inlineStr") { inline.get_or_insert_with(String::new).push_str(&xml_text(e.as_ref())); }
                else if !matches!(e.as_ref(), "") { cur_v.push_str(&xml_text(e.as_ref())); }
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

#[tauri::command]
pub fn sparse_open(path: String, state: State<'_, SparseCache>) -> Result<SparseOpen, String> {
    let t = Instant::now();
    let mut guard = state.0.lock().map_err(|_| "稀疏缓存锁失败")?;
    if !guard.contains_key(&path) {
        guard.insert(path.clone(), load_book(&path)?);
    }
    let b = guard.get(&path).ok_or("稀疏缓存缺失")?;
    Ok(SparseOpen { path, sheets: b.sheets.clone(), elapsed_ms: t.elapsed().as_millis() })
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

#[derive(Debug, Deserialize)]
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

fn patch_row(seg: &str, edits: &[SparseEdit]) -> String {
    let re = regex::Regex::new(r#"<c\b[^>]*\br="([A-Za-z]+)(\d+)"[^>]*(?:/>|[^>]*>[\s\S]*?</c>)"#).unwrap();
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
        if let Some(pos) = out.rfind("</row>") { out.insert_str(pos, &add); } else { out.push_str(&add); }
    }
    out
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
        if e.row == 0 { continue; }
        by_row.entry(e.row).or_default().push(e);
    }
    let patch_file = b.temp_dir.join("patched.xml");
    {
        let mut src = File::open(&source).map_err(|e| e.to_string())?;
        let mut dst = File::create(&patch_file).map_err(|e| e.to_string())?;
        let mut cursor = 0u64;
        for (row, start, end) in &offs {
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
        src.seek(SeekFrom::Start(cursor)).map_err(|e| e.to_string())?;
        std::io::copy(&mut src, &mut dst).map_err(|e| e.to_string())?;
    }
    // 生成新 zip：目标 worksheet 替换，其他条目原样复制
    let tmp = format!("{}.sheetx.tmp", output);
    {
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
            } else {
                std::io::copy(&mut entry, &mut zout).map_err(|e| e.to_string())?;
            }
        }
        zout.finish().map_err(|e| e.to_string())?;
    }
    fs::rename(&tmp, &output).map_err(|e| format!("rename {tmp} -> {output}: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn fixture() -> PathBuf { PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../public/test-assets/big.xlsx") }

    #[test]
    #[ignore = "手动：SHEETX_SPARSE_FILE=/path/to.xlsx cargo test sparse_external -- --ignored --nocapture"]
    fn sparse_external() {
        let p = std::env::var("SHEETX_SPARSE_FILE").expect("设置 SHEETX_SPARSE_FILE");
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
        let out = std::env::temp_dir().join("sheetx-sparse-save-test.xlsx");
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
}
