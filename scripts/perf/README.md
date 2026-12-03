# SheetPi 压测工具

用于验证大文件与多工作簿的内存/加载边界，不进入主 e2e 回归。

## 生成数据

```bash
# 需要 XlsxWriter（项目 .venv 或本机 python3 安装）
python3 scripts/perf/make-large-xlsx.py --rows 100000 --cols 8
# 输出 public/test-assets/perf-100000x8.xlsx（该目录 gitignore）
```

## 运行

```bash
# dev server 需运行；如服务器只监听 IPv6，可用 http://[::1]:5188/
SHEETPI_URL=http://localhost:5188/ .venv/bin/python3 scripts/perf/stress.py \
  --rows 100000 --cols 8 --docs 3
```

参数：

- `--rows` / `--cols`：对应生成的资产
- `--docs`：连续加载几个工作簿
- `--out`：结果 JSON 路径（默认 `/tmp/sheetpi-perf-*.json`）

脚本运行结束后会清理自己创建的 Chrome 配置目录（2026-11-24 起，对应审计 2.27）；审计时发现的旧 `sheetpi-*` 目录没有动。

## 2026-11-19 基线（macOS / headless Chrome 1440×900）

| 场景 | 导入 | 加载到画布 | JS 堆峰值/最终 | 结果 |
|---|---:|---:|---:|---|
| 100k × 8，1 本 | 1.6s | ~0.4s | 262MB | 通过；全表排序 1.4s |
| 300k × 8，1 本 | 4.5s | ~0.7s | 423MB | 通过 |
| 1M × 8，1 本 | 16.1s | ~1.9s | 976MB | 通过（单本；未测全量复杂操作） |
| 100k × 8，10 本 | 1.4s（共享源快照） | ~0.5s/本 | 628MB | 通过 |
| 50k × 8，20 本 | 0.7s（共享源快照） | ~0.4s/本 | 529MB（GC 后） | 通过，无崩溃 |

结论：

- 当前架构可以打开 100 万行 × 8 列，但单本已接近 1GB JS 堆；**不适合同时打开多本百万行文件**。
- 20 本 × 5 万行可运行，但内存随标签增长；正式支持多开 10–20 本前需要 LRU/挂起/释放策略。
- 1M 行只验证了打开、全选、首屏读取，未验证排序/汇总/图表等全量操作；这些操作应在大数据模式下限制或走 SQLite/DuckDB。
- 结果受机器、Chrome 版本、GC 影响，只作回归基线，不是承诺。
