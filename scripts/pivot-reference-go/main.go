// gen-reference: 透视 V 黄金参照样本生成器（excelize 实跑产物）。
// 用法: go run . <data.json> <outDir>
// 读入 TS 夹具生成器（scripts/make-pivot-fixtures.ts --emit-data）吐出的订单明细数据，
// 用 excelize 的 AddPivotTable 生成三份参照 xlsx（F1/F2/F3 同配置），
// 供「最小集元素清单」对照与校验器不误报验证。放在仓库外，不入库。
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"github.com/xuri/excelize/v2"
)

type orderRow struct {
	Region  string  `json:"region"`
	Product string  `json:"product"`
	Quarter string  `json:"quarter"`
	Amount  float64 `json:"amount"`
}

func check(err error, what string) {
	if err != nil {
		fmt.Fprintf(os.Stderr, "FAIL %s: %v\n", what, err)
		os.Exit(1)
	}
}

func writeDataSheet(f *excelize.File, rows []orderRow) {
	const sheet = "订单明细"
	check(f.SetSheetName("Sheet1", sheet), "rename default sheet")
	headers := []interface{}{"区域", "产品", "季度", "销售额"}
	for i, h := range headers {
		cell, _ := excelize.CoordinatesToCellName(i+1, 1)
		check(f.SetCellValue(sheet, cell, h), "header")
	}
	for rIdx, row := range rows {
		vals := []interface{}{row.Region, row.Product, row.Quarter, row.Amount}
		for cIdx, v := range vals {
			cell, _ := excelize.CoordinatesToCellName(cIdx+1, rIdx+2)
			check(f.SetCellValue(sheet, cell, v), "cell")
		}
	}
}

func baseOpts() excelize.PivotTableOptions {
	return excelize.PivotTableOptions{
		DataRange:         "订单明细!A1:D121",
		RowGrandTotals:    true,
		ColGrandTotals:    true,
		ShowDrill:         true,
		UseAutoFormatting: true,
		ShowRowHeaders:    true,
		ShowColHeaders:    true,
		ShowRowStripes:    true,
		ShowColStripes:    true,
		ShowLastColumn:    true,
	}
}

func main() {
	if len(os.Args) != 3 {
		fmt.Fprintln(os.Stderr, "usage: go run . <data.json> <outDir>")
		os.Exit(2)
	}
	raw, err := os.ReadFile(os.Args[1])
	check(err, "read data.json")
	var rows []orderRow
	check(json.Unmarshal(raw, &rows), "parse data.json")
	outDir := os.Args[2]
	check(os.MkdirAll(outDir, 0o755), "mkdir outDir")

	type spec struct {
		file string
		opts excelize.PivotTableOptions
	}
	specs := []spec{
		{"reference-excelize-F1-compact-row.xlsx", func() excelize.PivotTableOptions {
			o := baseOpts()
			o.PivotTableRange = "透视表!A3:B7"
			o.Rows = []excelize.PivotTableField{{Data: "区域", DefaultSubtotal: false}}
			o.Data = []excelize.PivotTableField{{Data: "销售额", Subtotal: "sum"}}
			o.CompactData = true
			return o
		}()},
		{"reference-excelize-F2-page-field.xlsx", func() excelize.PivotTableOptions {
			o := baseOpts()
			o.PivotTableRange = "透视表!A3:B8"
			o.Rows = []excelize.PivotTableField{{Data: "产品", DefaultSubtotal: false}}
			o.Filter = []excelize.PivotTableField{{Data: "季度"}}
			o.Data = []excelize.PivotTableField{{Data: "销售额", Subtotal: "sum"}}
			o.CompactData = true
			return o
		}()},
		{"reference-excelize-F3-tabular-2x2.xlsx", func() excelize.PivotTableOptions {
			o := baseOpts()
			o.PivotTableRange = "透视表!A3:L20"
			o.ClassicLayout = true
			o.Rows = []excelize.PivotTableField{{Data: "区域", DefaultSubtotal: false}, {Data: "产品", DefaultSubtotal: false}}
			o.Columns = []excelize.PivotTableField{{Data: "季度"}}
			o.Data = []excelize.PivotTableField{{Data: "销售额", Subtotal: "sum"}, {Data: "销售额", Subtotal: "count"}}
			return o
		}()},
	}

	for _, sp := range specs {
		f := excelize.NewFile()
		writeDataSheet(f, rows)
		_, err := f.NewSheet("透视表")
		check(err, "NewSheet 透视表")
		check(f.AddPivotTable(&sp.opts), "AddPivotTable "+sp.file)
		out := filepath.Join(outDir, sp.file)
		check(f.SaveAs(out), "SaveAs "+sp.file)
		check(f.Close(), "Close")
		fmt.Println("written:", out)
	}
}
