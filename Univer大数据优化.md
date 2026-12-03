# Univer 大数据优化调研（2026-11-19）

> ⚠️ 历史调研/审计（2026-11-19），结论可能已过时；现状以 [AI能力设计.md](AI能力设计.md)、[待做功能清单.md](待做功能清单.md) 为准。

> 目标文件：`合同明细_逾期及还款中_20261115_中英表头.xlsx`
> 规模：**90,744 行 × 88 列 ≈ 800 万格**。
> 实测普通可编辑模式把 WebKit 进程推到约 **10GB**，必须改变加载模型，不能靠调 CSS/参数解决。

## 1. 已确认的事实

### Univer 的虚拟化只优化“渲染”，不优化“数据模型”

官方维护者在 [Discussion #1109](https://github.com/dream-num/univer/discussions/1109) 明确回复：

> We have virtual scroll working on canvas just like virtual scroll for DOM. Only rows in the viewport would be rendered.

即：**只渲染视口行**，但已载入工作表的单元格数据仍完整驻留在内存。社区继续追问“只懒加载数据、滚动时换窗口、释放旧数据”，官方没有给出内建方案。

所以对我们这个文件：

- 打开时 `xlsxToSnapshot` 已把 8M 单元格变成 JS 对象；
- 再把 8M 单元格交给 Univer；
- 切标签时 `getSnapshot` 又可能复制整本；
- 会话/备份/撤销再叠加副本；
- 10GB 是数据模型 + 多份快照的结果，不是渲染层。

### 合并单元格/复杂功能会进一步放大问题

[Issue #6488](https://github.com/dream-num/univer/issues/6488)：合并单元格时，1 万条数据筛选可慢 10 多秒，合并越多越慢。大文件上启用筛选/公式/合并/图表只会更糟。

## 2. 不能走的路

- 只加 CSS、`will-change`、减少重绘：不解决 8M 数据对象。
- 只把 ExcelJS 解析放 Worker：主线程不卡了，但 Univer 仍然吃 8M 数据，内存照样爆。
- 只把 `cellData` 换成更紧凑对象：能省一部分，但仍是 O(总格数) 内存，且公式/样式/撤销都要保留。
- 为了“完整编辑”强行加载：用户机器会被拖死，不能作为默认路径。

## 3. 已验证可借鉴的开源架构

[genspark-ai/genoffice](https://github.com/genspark-ai/genoffice) 的 spreadsheet 架构文档明确写了大数据做法：

- Rust sidecar 只读 ZIP 元数据、workbook relationships、worksheet dimensions、shared strings，**不构建 JS 全量工作簿快照**。
- Univer 先用 **worksheet dimensions + 空 sparse cellData** 启动。
- 第一次范围请求时，sidecar 流式解析 worksheet XML，按 **256 行 chunk** 建临时索引；范围请求只等需要的 chunk，后台继续解析。
- 滚动/切换 sheet 时请求 **visible range + buffer**；安装新窗口前清空旧范围和格式，渲染器内存不随总工作簿增长。
- 大工作簿在流式路径验证期间先做**只读**；写入走 copy-on-write OOXML gateway（只改目标单元格/关系，未触碰条目保持字节不变）。

这比“把 8M 格塞进 Univer”高一个维度：**Univer 只是视口渲染器，数据由 sidecar 按窗口提供。**

## 4. SheetPi 应该怎么做

### Phase A：大文件稀疏窗口（已落地 MVP）

```text
Tauri 文件
  → Rust sparse reader（ZIP + quick-xml，按 256 行 chunk）
  → sparse_open：sheet 名、行数/列数、首屏窗口
  → Univer 只创建 sheet 尺寸 + 空 cellData
  → 滚动/切 sheet：sparse_range(sheet, startRow, rows, cols)
  → 安装新窗口前 clear 旧窗口
```

已实现：

- `sparse_open`：ZIP 元数据 + worksheet dimensions + shared strings + 行索引
- `sparse_range`：按 400 行视口窗口读取，临时解压 XML 后随机 seek
- 前端把 Univer 建成 sheet 尺寸 + 空 cellData，滚动轮询视口，安装/清理窗口
- 90,744 × 88 打开约 3–4 秒（debug 测试；release 更快），不再 10GB
- 当前窗口可编辑**单元格值**；保存调用 `sparse_save` patch worksheet XML。
- 稀疏模式汇总走 `native_summary`：完整 sheet 在 DuckDB 上聚合，生成独立静态汇总表；不再使用 Univer 公式矩阵。图表/格式/合并仍待后续。

仍未做：

- 公式/样式/合并/筛选/日期格式保真
- 完整编辑兼容（Phase B 后续）

### Phase B：编辑与保存（值级 MVP）

- 视口内编辑收进 journal；
- 保存时 Rust 按行 patch worksheet XML，其他 ZIP 条目原样复制；
- 值支持数字和 inlineStr；公式、样式、合并、筛选、冻结、图表尚未兼容；
- 有单元测试验证“改一个单元格、其他行不变”；
- 完整编辑兼容仍要单独做。

### Phase C：Web 端

- 同一思路：Worker/JSZip 流式解析 + 稀疏窗口；
- 或 Rust/WASM sidecar；
- 不做全量 Univer 快照。

## 4.5 SheetPi 的规模边界（统一定义）

以 **单元格数（行 × 列）** 判定，不看文件 MB 数：

| 规模 | 单元格 | 行为 |
|---|---:|---|
| 小文件 | < 500,000 | 普通可编辑模式，无提示 |
| 大文件提醒 | 500,000–999,999 | 普通模式；顶部提示；会话恢复点按预算取舍（合计约 50 万格、最多 50 个标签），过大的标签只跳过它自己并提示（2026-11-24 起，`src/files.ts`） |
| 超大文件 | ≥ 1,000,000 | Tauri：打开前预检，改用稀疏窗口；不再全量灌 Univer |
| SQL 查询 | ≤ 200,000 行 | 建立 SQLite 索引；超过走直接分页窗口 |
| 多工作簿 | — | 最多同时保留 5 个已加载快照 |
| Web(Chrome) | > 15MB 文件 | 只警告，不阻止；仍走普通可编辑模式。实测 40MB 级约 2–3GB，用户可接受则继续 |
| Tauri(WKWebView) | ≥ 1,000,000 格 | 暂走稀疏窗口；同一文件当时观察到 WebContent RSS 约 10GB，需按统一口径复测 |

注意：

- 1,000,000 是 **Tauri/WKWebView 的工程保护阈值**，不是 Univer 理论上限；Excel 上限 1,048,576 行。
- Web Chrome 和 Tauri WKWebView 内存表现可能差异很大：同一 40MB 文件 Chrome 约 2–3GB，WKWebView 当时观察到约 10GB。
- **注意口径**：不同进程模型的 RSS 不能直接当作“用户可用内存”严格对比；10GB 是当时 Tauri release 的 WebContent RSS 读数，不是严谨 benchmark。应做同文件、同版本、同操作链路的复测，再决定是否值得为 macOS 引入 Electron/CEF。
- Windows 的 Tauri 使用 WebView2（Chromium），表现可能接近 Chrome，不应直接套用 macOS WKWebView 的结论。
- 稀疏窗口按 **400 行/窗口**加载，滚动时预取下一段；旧 240 行方案有拼接感，已改为 400 行并在窗口尾部前预取。
- 用户文件 90,744 × 83 ≈ 7,531,752 格 → 属于“超大文件”，必须稀疏。
- 文件 29MB 但只有 1,000 行 × 10 列时，按单元格数仍属小文件；反过来说 5MB 也可能是大文件。
- 单元格数按每张表实际使用的区域统计（2026-11-24 修3，`src/convert.ts` 的 `__stats`）：导入后抬高空白网格不会再让多工作表的小文件被误判成大文件。

## 4.6 如果 WKWebView 确实不适合，其他方案

1. **Web 端 Chrome 全量编辑**：你实测 40MB 级约 2–3GB，可接受就保留；这是最省事的路径。
2. **Electron / CEF 桌面壳**：用 Chromium 替换 WKWebView，复用现有 React/Univer；代价是安装包更大、内存仍 2–3GB。
3. **Tauri + 原生稀疏窗口**：当前方案，适合只读/局部编辑，不适合完整公式计算。
4. **Tauri + 原生虚拟表格（Glide/Perspective）**：不用 Univer 承载大数据，但失去部分表格编辑能力。
5. **Windows Tauri/WebView2 单独验证**：Chromium 内核，可能不需要 macOS 这套稀疏限制。
6. **拆文件/只导入需要的列**：最土但最稳。

## 5. 当前已经采取的“止血”措施

- 打开前按文件尺寸预检：> **1,000,000 格**不再直接进入普通 Univer 加载。
- 大文件提示原生只读窗口；取消则明确不加载，避免 10GB OOM。
- 打开时显示等待转圈，避免“点了没反应”。
- 大文档（≥100 万格，`src/appHelpers.ts` 的 `isLargeDoc`）跳过自动备份、LRU 搬移等频繁全量快照，避免切标签/点按钮时反复全量快照；会话恢复点另按预算取舍（每标签约 50 万格、最多 50 个，过大的标签只跳过它自己——见上文 §4.5，`src/files.ts`）。
- 切换标签时，未修改的文档不再重建快照。

这些只能避免崩溃，**真正解决仍然是稀疏窗口**。

## 6. 结论

- 8M 格不适合进入 Univer 的完整数据模型；这不是 SheetPi 参数问题。
- 不要再尝试“全量加载 + 更多优化”；方向应是 **Univer 视口 + Rust 稀疏 sidecar**。
- 最接近的成熟参考是 genoffice 的 256-row chunk/visible-range 架构。
- 下一步应实现 Phase A 只读稀疏窗口，先让这个 90,744×88 文件秒开、可滚动，再讨论编辑。

## 参考

- Univer Discussion #1109：https://github.com/dream-num/univer/discussions/1109
- Univer Issue #6488：https://github.com/dream-num/univer/issues/6488
- genoffice architecture：https://github.com/genspark-ai/genoffice/blob/4a40b055959f2041ec9d42838a98370e0b61ad8b/apps/sheets/docs/architecture.md
- Univer Showcase 性能页：https://office.univer.ai/zh-CN?filter=sheets&category=performance
