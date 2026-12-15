# 黄金参照样本（透视 V / PV-1）

这个目录放「真实软件写出来的」透视 xlsx，用途有二：

1. **校验器不误报的对照**：`scripts/test-pivot-package.ts` 会对本目录全部文件跑
   `checkPivotPackage`（`src/pivot/packageCheck.ts`），真实文件必须零报错。
2. **B-b 写出器（PB-1）的结构对照**：SheetPi 的最小集 XML 与这里的逐元素比对。

| 文件 | 来源 | 说明 |
|---|---|---|
| `reference-excelize-F1-compact-row.xlsx` | excelize（Go）实跑生成 | 行=区域、值=求和(销售额)，紧凑布局；与夹具 F1 同配置 |
| `reference-excelize-F2-page-field.xlsx` | 同上 | 行=产品、页=季度、值=求和(销售额)，紧凑布局；与夹具 F2 同配置 |
| `reference-excelize-F3-tabular-2x2.xlsx` | 同上 | 行=区域+产品、列=季度、值=求和+计数，ClassicLayout（表格布局）；与夹具 F3 同配置 |
| `ExcelPivotTableSample-apache-poi.xlsx` | [apache/poi](https://github.com/apache/poi) 仓库 `test-data/spreadsheet/ExcelPivotTableSample.xlsx`（Apache-2.0） | Excel 亲手写的样本：2 张透视表、2 个缓存、带 pivotCacheRecords（saveData=1 路径的覆盖） |

## 再生成 excelize 参照

```bash
cd scripts/pivot-reference-go
go run . <data.json> <outDir>          # 需要 Go 工具链；data.json 用
pnpm tsx scripts/make-pivot-fixtures.ts --emit-data /tmp/data.json   # 先吐种子数据
```

入库的三份 excelize 参照生成于 2026-12-15，excelize master `66d5f70`（配置见
`scripts/pivot-reference-go/main.go`；go.mod 钉的是 v2.9.1 tag，重生成输出若有出入以入库文件为准）。

## 夹具（不入库，运行时生成）

夹具 F1-F4 / F1s-F3s 生成到 `public/test-assets/pivot/`（gitignore 内），一条命令：

```bash
pnpm tsx scripts/make-pivot-fixtures.ts
```

F5（WPS 手工建表底本）见 `docs/pivot-v-validation.md`。
