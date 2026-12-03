//! 原生 xlsx 解析 + DuckDB 查询（Tauri 桌面侧，不经浏览器转换）。
use calamine::{open_workbook_auto, Data, Reader};
use duckdb::{appender_params_from_iter, types::ValueRef, Connection};
use serde::{Deserialize, Serialize};
use std::time::Instant;

#[derive(Debug, Clone, Serialize)]
pub struct NativeSheetInfo {
    pub name: String,
    pub rows: u64,
    pub cols: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct NativeInfo {
    pub path: String,
    pub sheets: Vec<NativeSheetInfo>,
    pub elapsed_ms: u128,
}

#[derive(Debug, Serialize)]
pub struct NativeQuery {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Option<String>>>,
    pub has_more: bool,
    pub elapsed_ms: u128,
    pub total_rows: u64,
}

fn value_ref_to_string(v: ValueRef<'_>) -> Option<String> {
    match v {
        ValueRef::Null => None,
        ValueRef::Boolean(b) => Some(b.to_string()),
        ValueRef::TinyInt(x) => Some(x.to_string()),
        ValueRef::SmallInt(x) => Some(x.to_string()),
        ValueRef::Int(x) => Some(x.to_string()),
        ValueRef::BigInt(x) => Some(x.to_string()),
        ValueRef::HugeInt(x) => Some(x.to_string()),
        ValueRef::UHugeInt(x) => Some(x.to_string()),
        ValueRef::UTinyInt(x) => Some(x.to_string()),
        ValueRef::USmallInt(x) => Some(x.to_string()),
        ValueRef::UInt(x) => Some(x.to_string()),
        ValueRef::UBigInt(x) => Some(x.to_string()),
        ValueRef::Float(x) => Some(x.to_string()),
        ValueRef::Double(x) => Some(x.to_string()),
        ValueRef::Decimal(x) => Some(x.to_string()),
        ValueRef::Text(s) => Some(String::from_utf8_lossy(s).to_string()),
        ValueRef::Blob(b) => Some(format!("<{} bytes>", b.len())),
        other => Some(format!("{other:?}")),
    }
}

fn cell_to_string(c: &Data) -> Option<String> {
    match c {
        Data::Empty => None,
        Data::String(s) => Some(s.clone()),
        Data::Float(f) => Some(f.to_string()),
        Data::Int(i) => Some(i.to_string()),
        Data::Bool(b) => Some(b.to_string()),
        Data::DateTime(dt) => Some(dt.to_string()),
        Data::DateTimeIso(s) => Some(s.clone()),
        Data::DurationIso(s) => Some(s.clone()),
        Data::Error(e) => Some(format!("#ERR:{e:?}")),
    }
}

/// 快速读取工作表尺寸，不构建 Univer 快照。
#[tauri::command]
pub fn native_xlsx_info(path: String) -> Result<NativeInfo, String> {
    let t = Instant::now();
    let mut wb = open_workbook_auto(&path).map_err(|e| format!("打开 xlsx 失败：{e}"))?;
    let names = wb.sheet_names().to_vec();
    let mut sheets = Vec::with_capacity(names.len());
    for name in names {
        let range = wb
            .worksheet_range(&name)
            .map_err(|e| format!("读取工作表 {name} 失败：{e}"))?;
        sheets.push(NativeSheetInfo {
            name,
            rows: range.height() as u64,
            cols: range.width() as u64,
        });
    }
    Ok(NativeInfo { path, sheets, elapsed_ms: t.elapsed().as_millis() })
}

/// 只读查询的白名单检查：去掉结尾分号后，只放行单条 SELECT / WITH / EXPLAIN。
fn check_readonly_sql(sql: &str) -> Result<String, String> {
    let raw = sql.trim().trim_end_matches(';').trim();
    let lowered = raw.to_ascii_lowercase();
    if raw.contains(';') {
        return Err("只允许单条只读查询".into());
    }
    if !(lowered.starts_with("select") || lowered.starts_with("with") || lowered.starts_with("explain")) {
        return Err("只允许只读查询（SELECT / WITH / EXPLAIN）".into());
    }
    Ok(raw.to_string())
}

/// 原生读取 xlsx 某表 -> DuckDB 内存表 -> 只读 SQL 分页。
/// 表名固定 data，列名 c0..cN；所有列按 VARCHAR 写入，SQL 里可 CAST。
///
/// 解析结果走 `NativeCache`（按“路径 + 修改时间 + 大小”失效）；解析和 DuckDB 建表都是阻塞活，
/// 放到后台线程执行，查询期间界面线程不被占住。
#[tauri::command]
pub async fn native_xlsx_query(
    app: tauri::AppHandle,
    path: String,
    sheet: String,
    sql: String,
    page: u32,
    page_size: u32,
) -> Result<NativeQuery, String> {
    let raw = check_readonly_sql(&sql)?;
    tauri::async_runtime::spawn_blocking(move || {
        // 只在查缓存时短暂持锁（Range 用 Arc 共享，克隆很便宜），查询本身不挡翻页
        let range = {
            let cache = app.state::<NativeCache>();
            let mut guard = cache.0.lock().map_err(|_| "原生缓存锁失败")?;
            let book = ensure_book(&mut guard, &path)?;
            book.ranges.get(&sheet).cloned().ok_or_else(|| format!("读取工作表 {sheet} 失败：工作表不存在"))?
        };
        query_on_range(&range, &raw, page, page_size)
    })
    .await
    .map_err(|e| format!("查询线程异常：{e}"))?
}

/// 在一张已解析的工作表上执行一次只读查询（同步；上面的命令把它放到后台线程里跑）。
fn query_on_range(range: &Range<Data>, raw: &str, page: u32, page_size: u32) -> Result<NativeQuery, String> {
    let t = Instant::now();
    let width = range.width();
    if width == 0 {
        return Err("工作表为空".into());
    }
    let total_rows = range.height().saturating_sub(1) as u64;
    let conn = Connection::open_in_memory().map_err(|e| format!("DuckDB 初始化失败：{e}"))?;
    let cols = (0..width).map(|i| format!("c{i} VARCHAR")).collect::<Vec<_>>().join(",");
    conn.execute_batch(&format!("CREATE TABLE data ({cols})"))
        .map_err(|e| format!("建表失败：{e}"))?;

    // Appender 批量写入；所有值统一 Option<String>，避免动态类型分派
    {
        let mut app = conn.appender("data").map_err(|e| format!("Appender 失败：{e}"))?;
        for row in range.rows().skip(1) {
            let vals: Vec<Option<String>> = (0..width).map(|i| row.get(i).and_then(cell_to_string)).collect();
            app.append_row(appender_params_from_iter(vals))
                .map_err(|e| format!("写入 DuckDB 失败：{e}"))?;
        }
        app.flush().map_err(|e| format!("DuckDB flush 失败：{e}"))?;
    }

    let page = page.max(0) as u64;
    let size = page_size.clamp(1, 1000) as u64;
    let wrapped = format!("SELECT * FROM ({raw}) LIMIT {} OFFSET {}", size + 1, page * size);
    let mut stmt = conn.prepare(&wrapped).map_err(|e| format!("查询失败：{e}"))?;
    stmt.execute([]).map_err(|e| format!("执行查询失败：{e}"))?;
    let columns: Vec<String> = stmt.column_names().into_iter().map(|s| s.to_string()).collect();
    let mut rows_out: Vec<Vec<Option<String>>> = Vec::new();
    let mut rows = stmt.query([]).map_err(|e| format!("执行查询失败：{e}"))?;
    while let Some(row) = rows.next().map_err(|e| format!("读取结果失败：{e}"))? {
        let mut vals = Vec::with_capacity(columns.len());
        for i in 0..columns.len() {
            vals.push(row.get_ref(i).ok().and_then(value_ref_to_string));
        }
        rows_out.push(vals);
    }
    let has_more = rows_out.len() as u64 > size;
    rows_out.truncate(size as usize);
    Ok(NativeQuery { columns, rows: rows_out, has_more, elapsed_ms: t.elapsed().as_millis(), total_rows })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn fixture() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../public/test-assets/big.xlsx")
    }

    #[test]
    fn native_xlsx_parse_and_duckdb_query() {
        let path = fixture();
        assert!(path.exists(), "缺少测试文件 {}", path.display());
        let info = native_xlsx_info(path.to_string_lossy().to_string()).expect("native info");
        assert_eq!(info.sheets.len(), 1);
        assert_eq!(info.sheets[0].name, "大数据");
        assert!(info.sheets[0].rows >= 20_000);
        assert!(info.sheets[0].cols >= 8);

        let q = query_cached(&path.to_string_lossy(), "大数据", "SELECT COUNT(*) AS n, SUM(CAST(c2 AS DOUBLE)) AS total FROM data", 0, 10)
            .expect("native query");
        assert_eq!(q.columns.len(), 2);
        assert_eq!(q.rows.len(), 1);
        assert_eq!(q.rows[0][0].as_deref(), Some("20000"));
        assert!(q.rows[0][1].is_some());
        assert!(!q.has_more);
    }

    /// 走和命令一样的路径：校验 SQL -> 缓存取书 -> 查询。
    fn query_cached(path: &str, sheet: &str, sql: &str, page: u32, page_size: u32) -> Result<NativeQuery, String> {
        let raw = check_readonly_sql(sql)?;
        let mut cache = HashMap::new();
        let book = ensure_book(&mut cache, path)?;
        let range = book.ranges.get(sheet).ok_or("工作表不存在")?.clone();
        query_on_range(&range, &raw, page, page_size)
    }

    #[test]
    fn native_rejects_writes_and_multi_statements() {
        assert!(check_readonly_sql("UPDATE data SET c0='x'").is_err());
        assert!(check_readonly_sql("SELECT 1; DROP TABLE data").is_err());
        assert!(check_readonly_sql("  select 1  ").is_ok());
    }

    #[test]
    fn native_query_reuses_parse_cache_until_file_changes() {
        let dir = std::env::temp_dir().join(format!(
            "sheetpi-native-cache-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("big.xlsx");
        std::fs::copy(fixture(), &path).unwrap();
        let p = path.to_string_lossy().to_string();
        let mut cache = HashMap::new();

        let gen1 = {
            let book = ensure_book(&mut cache, &p).expect("第一次解析");
            let q = query_on_range(&book.ranges["大数据"], "SELECT COUNT(*) AS n FROM data", 0, 5).expect("query");
            assert_eq!(q.rows[0][0].as_deref(), Some("20000"));
            book.generation
        };
        let gen2 = {
            let book = ensure_book(&mut cache, &p).expect("第二次");
            query_on_range(&book.ranges["大数据"], "SELECT COUNT(*) AS n FROM data", 0, 5).expect("query");
            book.generation
        };
        assert_eq!(gen1, gen2, "文件没变时不应重新解析");
        assert_eq!(stamp_of(&p).unwrap().len, std::fs::metadata(&path).unwrap().len());

        // 换一个大小不同的文件（多一个 zip 条目）：缓存必须失效并重新解析
        let len_before = stamp_of(&p).unwrap().len;
        let other = dir.join("other.xlsx");
        add_dummy_entry(&path, &other);
        std::fs::copy(&other, &path).unwrap();
        assert!(stamp_of(&p).unwrap().len > len_before, "文件大小确实变了");
        let gen3 = {
            let book = ensure_book(&mut cache, &p).expect("文件变化后重新解析");
            query_on_range(&book.ranges["大数据"], "SELECT COUNT(*) AS n FROM data", 0, 5).expect("query");
            book.generation
        };
        assert_ne!(gen3, gen1, "文件大小/修改时间变化后必须重新解析");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 复制一份 xlsx，额外塞一个 4KB 的小文件进去（大小必然不同，仍是合法的 xlsx）。
    fn add_dummy_entry(src: &std::path::Path, dst: &std::path::Path) {
        let mut zin = zip::ZipArchive::new(std::fs::File::open(src).unwrap()).unwrap();
        let mut zout = zip::ZipWriter::new(std::fs::File::create(dst).unwrap());
        let opts = zip::write::SimpleFileOptions::default();
        for i in 0..zin.len() {
            let mut entry = zin.by_index(i).unwrap();
            let name = entry.name().unwrap().to_string();
            zout.start_file(name, opts).unwrap();
            std::io::copy(&mut entry, &mut zout).unwrap();
        }
        let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        zout.start_file("sheetpi-cache-test.txt", stored).unwrap();
        std::io::Write::write_all(&mut zout, &vec![b'x'; 4096]).unwrap();
        zout.finish().unwrap();
    }

    #[test]
    fn native_summary_groups_full_data() {
        let path = fixture().to_string_lossy().to_string();
        let r = native_summary(path, "大数据".into(), vec![4], vec![SummaryValue { field: 2, agg: "sum".into() }]).expect("summary");
        assert_eq!(r.columns.len(), 2);
        assert_eq!(r.rows.len(), 4);
        assert!(r.rows.iter().all(|row| row[1].as_deref().and_then(|v| v.parse::<f64>().ok()).is_some()));
    }

    #[test]
    #[ignore = "手动大数据基准：cargo test native_1m -- --ignored --nocapture"]
    fn native_1m_benchmark() {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../public/test-assets/perf-1000000x8.xlsx");
        assert!(path.exists(), "先生成 1M 资产");
        let p = path.to_string_lossy().to_string();
        let book = load_book(&p).expect("native open");
        let first = book.info.sheets.first().expect("sheet");
        let range = book.ranges.get(&first.name).expect("range").as_ref();
        let t_page = Instant::now();
        let (rows, has_more) = page_from_range(range, 0, 200);
        eprintln!("native open: info={:?} first_page_ms={} rows={} has_more={}", book.info, t_page.elapsed().as_millis(), rows.len(), has_more);
        let info = native_xlsx_info(p.clone()).expect("native info");
        eprintln!("native info: {:?}", info);
        let q = query_cached(&p, "数据", "SELECT COUNT(*) AS n FROM data", 0, 10)
            .expect("native query");
        eprintln!("native query: {:?}", q);
        assert_eq!(q.rows[0][0].as_deref(), Some("1000000"));
    }
}

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;
use calamine::Range;
use tauri::Manager;

/// 缓存的有效性凭据：路径之外再看“修改时间 + 大小”，文件被外部改动后重新解析。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileStamp { pub len: u64, pub modified: Option<SystemTime> }

fn stamp_of(path: &str) -> Option<FileStamp> {
    let meta = std::fs::metadata(path).ok()?;
    Some(FileStamp { len: meta.len(), modified: meta.modified().ok() })
}

/// 每次解析都领一个号；测试靠它判断缓存有没有被复用。
static BOOK_GENERATION: AtomicU64 = AtomicU64::new(1);

pub struct CachedBook {
    pub info: NativeInfo,
    pub stamp: Option<FileStamp>,
    /// 解析代数：测试用它判断这次查询有没有复用缓存（生产代码不读）
    #[allow(dead_code)]
    pub generation: u64,
    pub ranges: HashMap<String, std::sync::Arc<Range<Data>>>,
}

#[derive(Default)]
pub struct NativeCache(pub Mutex<HashMap<String, CachedBook>>);

#[derive(Debug, Serialize)]
pub struct NativeOpen {
    pub info: NativeInfo,
    pub headers: Vec<Option<String>>,
    pub rows: Vec<Vec<Option<String>>>,
    pub has_more: bool,
}

#[derive(Debug, Serialize)]
pub struct NativePage {
    pub rows: Vec<Vec<Option<String>>>,
    pub has_more: bool,
}

fn load_book(path: &str) -> Result<CachedBook, String> {
    let t = Instant::now();
    let mut wb = open_workbook_auto(path).map_err(|e| format!("打开 xlsx 失败：{e}"))?;
    let names = wb.sheet_names().to_vec();
    let mut sheets = Vec::with_capacity(names.len());
    let mut ranges = HashMap::new();
    for name in names {
        let range = wb
            .worksheet_range(&name)
            .map_err(|e| format!("读取工作表 {name} 失败：{e}"))?;
        sheets.push(NativeSheetInfo {
            name: name.clone(),
            rows: range.height() as u64,
            cols: range.width() as u64,
        });
        ranges.insert(name, Arc::new(range));
    }
    Ok(CachedBook {
        info: NativeInfo { path: path.to_string(), sheets, elapsed_ms: t.elapsed().as_millis() },
        stamp: stamp_of(path),
        generation: BOOK_GENERATION.fetch_add(1, Ordering::Relaxed),
        ranges,
    })
}

/// 取缓存：命中就用，文件被改动（或第一次打开）时重新解析。
/// 文件取不到元信息（被删/无权限）时按过期处理，让 load_book 给出明确的错误。
fn ensure_book<'a>(cache: &'a mut HashMap<String, CachedBook>, path: &str) -> Result<&'a CachedBook, String> {
    let stamp = stamp_of(path);
    let fresh = cache.get(path).is_some_and(|book| stamp.is_some() && book.stamp == stamp);
    if !fresh { cache.remove(path); }
    if !cache.contains_key(path) {
        cache.insert(path.to_string(), load_book(path)?);
    }
    cache.get(path).ok_or_else(|| "原生缓存缺失".to_string())
}

fn page_from_range(range: &Range<Data>, offset: usize, limit: usize) -> (Vec<Vec<Option<String>>>, bool) {
    let width = range.width();
    let data_rows = range.height().saturating_sub(1);
    let size = limit.clamp(1, 5000);
    let start = offset.min(data_rows);
    let rows = range
        .rows()
        .skip(1 + start)
        .take(size)
        .map(|row| (0..width).map(|i| row.get(i).and_then(cell_to_string)).collect())
        .collect::<Vec<_>>();
    let has_more = start + rows.len() < data_rows;
    (rows, has_more)
}

/// 打开一次：原生解析并缓存所有工作表 Range；返回首屏（最多 200 行）。
///
/// 解析 100 万行要好几秒，是阻塞活，放到后台线程跑：命令本身立刻返回给事件循环，
/// 弹窗和转圈动画照常刷新，界面不像卡住（2026-11-30 之前是同步命令，在主线程上解析，整个窗口冻住）。
#[tauri::command]
pub async fn native_open(app: tauri::AppHandle, path: String) -> Result<NativeOpen, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cache = app.state::<NativeCache>();
        let mut guard = cache.0.lock().map_err(|_| "原生缓存锁失败")?;
        open_locked(&mut guard, &path)
    })
    .await
    .map_err(|e| format!("打开线程异常：{e}"))?
}

/// 同步实现（上面的命令把它放到后台线程里跑）。
fn open_locked(cache: &mut HashMap<String, CachedBook>, path: &str) -> Result<NativeOpen, String> {
    let book = ensure_book(cache, path)?;
    let first = book.info.sheets.first().ok_or("工作簿没有工作表")?;
    let range = book.ranges.get(&first.name).ok_or("工作表缓存缺失")?;
    let headers = range.rows().next()
        .map(|row| (0..range.width()).map(|i| row.get(i).and_then(cell_to_string)).collect())
        .unwrap_or_default();
    let (rows, has_more) = page_from_range(range, 0, 200);
    Ok(NativeOpen { info: book.info.clone(), headers, rows, has_more })
}

/// 分页读取：文件没变时不重新解析 xlsx，只访问已缓存的 Range。
/// 同样放后台线程：第一次分页时如果缓存失效要重新解析，不能让界面等。
#[tauri::command]
pub async fn native_page(app: tauri::AppHandle, path: String, sheet: String, offset: usize, limit: usize) -> Result<NativePage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cache = app.state::<NativeCache>();
        let mut guard = cache.0.lock().map_err(|_| "原生缓存锁失败")?;
        page_locked(&mut guard, &path, &sheet, offset, limit)
    })
    .await
    .map_err(|e| format!("读取线程异常：{e}"))?
}

/// 同步实现（上面的命令把它放到后台线程里跑）。
fn page_locked(cache: &mut HashMap<String, CachedBook>, path: &str, sheet: &str, offset: usize, limit: usize) -> Result<NativePage, String> {
    let book = ensure_book(cache, path)?;
    let range = book.ranges.get(sheet).ok_or("工作表不存在")?.as_ref();
    let (rows, has_more) = page_from_range(range, offset, limit.min(1000));
    Ok(NativePage { rows, has_more })
}

#[derive(Debug, Deserialize)]
pub struct SummaryValue { pub field: u32, pub agg: String }

#[derive(Debug, Serialize)]
pub struct NativeSummary { pub columns: Vec<String>, pub rows: Vec<Vec<Option<String>>>, pub elapsed_ms: u128 }

#[tauri::command]
pub fn native_summary(path: String, sheet: String, row_fields: Vec<u32>, values: Vec<SummaryValue>) -> Result<NativeSummary, String> {
    if values.is_empty() { return Err("至少选择一个值字段".into()); }
    let t = Instant::now();
    let mut wb = open_workbook_auto(&path).map_err(|e| format!("打开 xlsx 失败：{e}"))?;
    let range = wb.worksheet_range(&sheet).map_err(|e| format!("读取工作表失败：{e}"))?;
    let width = range.width();
    if width == 0 { return Err("工作表为空".into()); }
    let conn = Connection::open_in_memory().map_err(|e| format!("DuckDB 初始化失败：{e}"))?;
    let cols = (0..width).map(|i| format!("c{i} VARCHAR")).collect::<Vec<_>>().join(",");
    conn.execute_batch(&format!("CREATE TABLE data ({cols})")).map_err(|e| e.to_string())?;
    {
        let mut app = conn.appender("data").map_err(|e| e.to_string())?;
        for row in range.rows().skip(1) {
            let vals: Vec<Option<String>> = (0..width).map(|i| row.get(i).and_then(cell_to_string)).collect();
            app.append_row(appender_params_from_iter(vals)).map_err(|e| e.to_string())?;
        }
        app.flush().map_err(|e| e.to_string())?;
    }
    let group_expr = if row_fields.is_empty() {
        String::new()
    } else {
        row_fields.iter().map(|f| format!("COALESCE(c{f}, '(空白)') AS c{f}")).collect::<Vec<_>>().join(", ") + ", "
    };
    let value_expr = values.iter().map(|v| {
        let c = format!("c{}", v.field);
        let expr = match v.agg.as_str() {
            "count" => "COUNT(*)".to_string(),
            "avg" => format!("AVG(TRY_CAST({c} AS DOUBLE))"),
            "max" => format!("MAX(TRY_CAST({c} AS DOUBLE))"),
            "min" => format!("MIN(TRY_CAST({c} AS DOUBLE))"),
            _ => format!("SUM(TRY_CAST({c} AS DOUBLE))"),
        };
        format!("{expr} AS v{}", v.field)
    }).collect::<Vec<_>>().join(", ");
    let group_by = if row_fields.is_empty() { String::new() } else {
        format!(" GROUP BY {}", row_fields.iter().map(|f| format!("c{f}")).collect::<Vec<_>>().join(", "))
    };
    let order = if row_fields.is_empty() { String::new() } else {
        format!(" ORDER BY {}", row_fields.iter().map(|f| format!("c{f}")).collect::<Vec<_>>().join(", "))
    };
    let sql = format!("SELECT {group_expr}{value_expr} FROM data{group_by}{order} LIMIT 5000");
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("汇总 SQL 失败：{e}"))?;
    stmt.execute([]).map_err(|e| e.to_string())?;
    let columns: Vec<String> = stmt.column_names();
    let mut rows: Vec<Vec<Option<String>>> = Vec::new();
    let mut r = stmt.query([]).map_err(|e| e.to_string())?;
    while let Some(row) = r.next().map_err(|e| e.to_string())? {
        let mut vals = Vec::with_capacity(columns.len());
        for i in 0..columns.len() { vals.push(row.get_ref(i).ok().and_then(value_ref_to_string)); }
        rows.push(vals);
    }
    Ok(NativeSummary { columns, rows, elapsed_ms: t.elapsed().as_millis() })
}
