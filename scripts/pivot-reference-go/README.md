# pivot-reference-go：excelize 黄金参照生成器（透视 V / V-0）

用 excelize（Go）实跑生成「真实第三方库写出来的」透视 xlsx，作为 SheetPi 手写最小集的
黄金参照。生成物入库在 `tests/fixtures/pivot/reference/`（详见该目录 README）。

## 用法

```bash
# 1. 吐种子数据（订单明细 120 行，固定种子，与夹具同一份）
pnpm tsx scripts/make-pivot-fixtures.ts --emit-data /tmp/data.json

# 2. 生成三份参照（F1/F2/F3 同配置）
cd scripts/pivot-reference-go
go run . /tmp/data.json /tmp/reference
```

需要 Go 工具链（本机 `brew install go`）。依赖走 `GOPROXY=https://goproxy.cn,direct`。
首次运行 `go mod tidy` 拉取 excelize 依赖。

## 三个配置（与夹具一一对应）

| 输出 | Rows | Columns | Filter | Values | 布局 |
|---|---|---|---|---|---|
| `reference-excelize-F1-compact-row.xlsx` | 区域 | — | — | sum(销售额) | 紧凑 |
| `reference-excelize-F2-page-field.xlsx` | 产品 | — | 季度 | sum(销售额) | 紧凑 |
| `reference-excelize-F3-tabular-2x2.xlsx` | 区域+产品 | 季度 | — | sum+count(销售额) | ClassicLayout（表格布局） |

main.go 里的配置就是 SheetPi 夹具 F1/F2/F3 的最小集蓝图；手写 XML 部件
（`scripts/make-pivot-fixtures.ts`）逐元素镜像它的输出（布尔用 0/1 风格）。

本目录代码只在再生成参照时运行，不参与构建。
