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

/// 原生读取 xlsx 某表 -> DuckDB 内存表 -> 只读 SQL 分页。
/// 表名固定 data，列名 c0..cN；所有列按 VARCHAR 写入，SQL 里可 CAST。
#[tauri::command]
pub fn native_xlsx_query(
    path: String,
    sheet: String,
    sql: String,
    page: u32,
    page_size: u32,
) -> Result<NativeQuery, String> {
    let t = Instant::now();
    let raw = sql.trim().trim_end_matches(';').trim();
    let lowered = raw.to_ascii_lowercase();
    if raw.contains(';') {
        return Err("只允许单条只读查询".into());
    }
    if !(lowered.starts_with("select") || lowered.starts_with("with") || lowered.starts_with("explain")) {
        return Err("只允许只读查询（SELECT / WITH / EXPLAIN）".into());
    }
    let mut wb = open_workbook_auto(&path).map_err(|e| format!("打开 xlsx 失败：{e}"))?;
    let range = wb
        .worksheet_range(&sheet)
        .map_err(|e| format!("读取工作表 {sheet} 失败：{e}"))?;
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

        let q = native_xlsx_query(
            path.to_string_lossy().to_string(),
            "大数据".into(),
            "SELECT COUNT(*) AS n, SUM(CAST(c2 AS DOUBLE)) AS total FROM data".into(),
            0,
            10,
        )
        .expect("native query");
        assert_eq!(q.columns.len(), 2);
        assert_eq!(q.rows.len(), 1);
        assert_eq!(q.rows[0][0].as_deref(), Some("20000"));
        assert!(q.rows[0][1].is_some());
        assert!(!q.has_more);
    }

    #[test]
    fn native_rejects_writes_and_multi_statements() {
        let path = fixture();
        let path = path.to_string_lossy().to_string();
        assert!(native_xlsx_query(path.clone(), "大数据".into(), "UPDATE data SET c0='x'".into(), 0, 10).is_err());
        assert!(native_xlsx_query(path, "大数据".into(), "SELECT 1; DROP TABLE data".into(), 0, 10).is_err());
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
        let range = book.ranges.get(&first.name).expect("range");
        let t_page = Instant::now();
        let (rows, has_more) = page_from_range(range, 0, 200);
        eprintln!("native open: info={:?} first_page_ms={} rows={} has_more={}", book.info, t_page.elapsed().as_millis(), rows.len(), has_more);
        let info = native_xlsx_info(p.clone()).expect("native info");
        eprintln!("native info: {:?}", info);
        let q = native_xlsx_query(p, "数据".into(), "SELECT COUNT(*) AS n FROM data".into(), 0, 10)
            .expect("native query");
        eprintln!("native query: {:?}", q);
        assert_eq!(q.rows[0][0].as_deref(), Some("1000000"));
    }
}

use std::collections::HashMap;
use std::sync::Mutex;
use calamine::Range;
use tauri::State;

pub struct CachedBook {
    pub info: NativeInfo,
    pub ranges: HashMap<String, Range<Data>>,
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
        ranges.insert(name, range);
    }
    Ok(CachedBook {
        info: NativeInfo { path: path.to_string(), sheets, elapsed_ms: t.elapsed().as_millis() },
        ranges,
    })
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
#[tauri::command]
pub fn native_open(path: String, state: State<'_, NativeCache>) -> Result<NativeOpen, String> {
    let mut guard = state.0.lock().map_err(|_| "原生缓存锁失败")?;
    if !guard.contains_key(&path) {
        guard.insert(path.clone(), load_book(&path)?);
    }
    let book = guard.get(&path).ok_or("原生缓存缺失")?;
    let first = book.info.sheets.first().ok_or("工作簿没有工作表")?;
    let range = book.ranges.get(&first.name).ok_or("工作表缓存缺失")?;
    let headers = range.rows().next()
        .map(|row| (0..range.width()).map(|i| row.get(i).and_then(cell_to_string)).collect())
        .unwrap_or_default();
    let (rows, has_more) = page_from_range(range, 0, 200);
    Ok(NativeOpen { info: book.info.clone(), headers, rows, has_more })
}

/// 分页读取：不重新解析 xlsx，只访问已缓存的 Range。
#[tauri::command]
pub fn native_page(path: String, sheet: String, offset: usize, limit: usize, state: State<'_, NativeCache>) -> Result<NativePage, String> {
    let mut guard = state.0.lock().map_err(|_| "原生缓存锁失败")?;
    if !guard.contains_key(&path) {
        guard.insert(path.clone(), load_book(&path)?);
    }
    let book = guard.get(&path).ok_or("原生缓存缺失")?;
    let range = book.ranges.get(&sheet).ok_or("工作表不存在")?;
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
