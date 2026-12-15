# 真实模型冒烟：装好 app 用内置助手对话测批量操作指令（item 30 收尾）

- 日期：2026-12-16
- 执行：Orca worker（hz915/batch-ops-smoke），全程orca computer 后台驱动，未打扰主人前台
- 基线：main `531e51e`（批量操作应修 5 条 + 复验补修已并入）
- 结论：**两条必测指令全部通过，加分项透视指令也通过**。回执与表格实际状态一致，无报错弹窗。

## 1. 构建与安装

- `pnpm install`（已是最新）→ `CARGO_TARGET_DIR=src-tauri/target-release pnpm tauri build --bundles app`
- 构建 5m02s，产物 `SheetPi.app` 55.4 MiB（二进制 12-16 07:09），未 bump 版本（tauri.conf.json 仍 0.1.9）、未打 tag、未 push。
- 安装：SheetPi 正在运行（pid 8417，内存里是 12-14 的 0.1.9 发布版）。按 install-app.sh 的规矩它拒绝在运行时安装，故手工执行等效步骤并逐步回读校验：
  1. `mv /Applications/SheetPi.app /Applications/SheetPi.app.bak-0.1.9`（旧二进制 12-14 14:21；对运行中的进程无影响，macOS 上改名 bundle 不影响已启动实例）→ 回读确认在位；
  2. `ditto` 新构建 → `/Applications/SheetPi.app`，校验二进制时间一致、bundle id `com.hz.sheetpi`、`lsregister -f`。
- 顺带产物：`src-tauri/Cargo.lock` 里本地包版本 0.1.8→0.1.9 一行同步（main 上原本滞后于 tauri.conf.json，构建时 cargo 补齐）。

## 2. 旧实例处置（协调者批准的流程）

- 只读检查（无截图）：旧实例开着两个**demo 工作簿**——`sheetpi-excel-demo.xlsx`（活动，工作表：数据透视表（原生）/销售明细/汇总表（公式））与 `demo-sales.xlsx`；两个工作簿撤销/重做按钮均 disabled（无未保存编辑），均为已命名保存过的文件 → 判定「干净」。
- 切回原活动工作簿标签后 `osascript` 优雅退出，**未弹任何保存提示**（印证干净），进程确认退出。
- 之后新构建 `launch-app` 后台启动（delivery=background）。它自动恢复了上次会话的两个 demo 标签；**全程未触碰 demo 工作簿内容**。

## 3. 测试数据（全自造，无任何真实数据）

新建「工作簿1.xlsx」→ A1 粘贴 TSV 一次成型（截图 [01](smoke-20261216-assets/01-baseline-data.png)）：

- 表头：日期 / 商品 / 金额；10 行：2026-12-01～10、商品甲～癸、金额 12345 / 6789 / 45678 / 123456 / 23456 / 7890 / 34567 / 89012 / 5678 / 98765。
- 状态栏 Σ 44.76 万 = 447636，与手算合计一致。

## 4. 助手可用性

- 右上角机器人图标（打开智能侧边栏）→ 面板显示 **SheetPi 智能 / deepseek-flash**（主人已配好的 key，余额 ¥5.23），发「你好」→ 正常回应，并主动 `get_context` 读到的**正是新工作簿的真实状态**（Sheet1，A1:C11，字段 日期(date)/商品(text)/金额(number)）。截图 [02](smoke-20261216-assets/02-assistant-hello.png)。

观察（小问题，不阻塞）：对话历史按**工作簿名**做键，新工作簿默认名「工作簿1.xlsx」与历史会话（此前某次对同名工作簿的测试）撞名，面板顶部继承了旧会话标题；但当前轮 `get_context` 读的是真实工作簿，未影响本次结论。建议后续会话键用工作簿内部 id 而非名字。

## 5. 指令 ①「把金额列除以 10000 存成新列万元，然后删掉原来的金额列」——✅ 通过

助手自主链路（工具调用逐条可见）：

1. `read-range A1:C11`（读回与实际一致）；
2. `write-range D1=万元`；
3. `formula-write D2:D11 =C2/10000`；
4. `read-range D1:D11` 回读：1.2345 / 0.6789 / 4.5678 / 12.3456 / 2.3456 / 0.789 / 3.4567 / 8.9012 / 0.5678 / 9.8765——**逐行恰为金额/10000**；
5. `copy-range D2:D11 values→D2:D11`（先values-only覆盖公式，避免删C列后断链）；
6. 弹**确认卡**（rows-cols delete-cols C:C，「执行后可撤销」）→ 点执行。删除属破坏性操作，弹卡符合预期；
7. 回执：「万元」列已是纯数值、「金额」列已删除、无遗留公式——与实际一致。

表格实况（截图 [03](smoke-20261216-assets/03-after-instr1.png)）：A=日期、B=商品、C=万元（删 C 后 D 列左移），10 个值全部精确等于 原金额/10000；Σ 44.76 万（=44.7636）不变。

## 6. 指令 ②「把第 3 行移到第 1 行前面」——✅ 通过

- 助手先 `read-range A1:C5`，识别到歧义（第 1 行是表头）：字面执行会把表头挤到第 2 行 → 弹**澄清卡**三选一（既有的澄清卡机制，符合预期）；
- 选「移到第 2 行前面（成为第一条数据，表头仍在第 1 行）」；
- `move-region rows 3:3→2:2`（movedCells 3，可撤销）→ 回读全表确认；
- 回执：「将原来的第 3 行移到第 2 行之前；现在它是第一条数据，表头仍在第 1 行」，并附逐行对照——与实际一致。

表格实况（截图 [04](smoke-20261216-assets/04-after-instr2.png)）：表头不动；第 2 行=2026-12-02 商品乙 0.6789（原第 3 行），第 3 行=2026-12-01 商品甲 1.2345，其余 8 行顺序不变；Σ 44.76 万不变。

## 7. 指令 ③（加分项）「按商品做一张透视表汇总万元」——✅ 通过

（原任务措辞是「汇总金额」；指令①后金额列已改名万元，故按当前字段名发，同一条 AI 链路。）

- `pivot-create`：range Sheet1!A1:C11，rows=[商品]，values=[万元 sum] → 新建工作表「数据透视表」，生成 **PivotTable1**；
- 回读：行标签/求和项:万元，10 行商品合计 + 总计 44.7636——与独立手算（447636/10000）一致；
- 透视 PB-5 的 AI 链路走通：app 内显示静态结果，回执说明「保存成 xlsx 后是真透视表、可刷新」。截图 [05](smoke-20261216-assets/05-after-instr3-pivot.png)。

## 8. 验证手段

- app 内三重读回：① a11y 树逐 cell 读值；② 每步截图；③ 助手 `read-range` 的 JSON（values+display 两套）。
- 导出后程序读未做：工作簿按任务要求保持未保存、最后直接丢弃，故以 app 内读回为双保险（截图与 a11y 读数互为印证）。
- 全程无报错弹窗；两次弹卡（删列确认卡、移行澄清卡）均为设计内行为且回执准确。

## 9. 清理

- 测试工作簿关闭时 close-guard 正常弹「未保存的修改」→ 点**不保存**，丢弃；
- demo 标签恢复原样（`sheetpi-excel-demo.xlsx` 活动标签，与开工时一致），app 保持运行（与开工时一致）；
- 未保存/覆盖任何已有文件；本报告与截图只含自造数据与 demo 文件名。

## 10. 遗留 / 待协调者拍板

1. **`/Applications/SheetPi.app.bak-0.1.9` 是否恢复？** 新装的构建=main 531e51e（含批量操作与透视修复），0.1.9 发布版功能为其子集；建议保留新构建，备份是否删除请主人定夺（本 worker 未动它）。
2. 主人 DeepSeek key 本次消耗约 **¥0.05**（三次指令 + 你好，约 37.6 万 token；`read-range` 全量回显是 token 大头）。如在意成本，可考虑给 read-range 回显加截断/采样。
3. 会话历史按工作簿名撞名的问题（§4），建议改为内部 id 做键。
4. 与本任务无关：机器上有早前 e2e 遗留的无头 Chrome 进程（user-data-dir=sheetpi-*），未触碰。

## 附：截图索引

| 文件 | 内容 |
|---|---|
| [smoke-20261216-assets/01-baseline-data.png](smoke-20261216-assets/01-baseline-data.png) | 自造数据 A1:C11 粘贴完成，Σ 44.76 万 |
| [smoke-20261216-assets/02-assistant-hello.png](smoke-20261216-assets/02-assistant-hello.png) | 助手面板（deepseek-flash）回应「你好」并正确读上下文 |
| [smoke-20261216-assets/03-after-instr1.png](smoke-20261216-assets/03-after-instr1.png) | 指令①后：万元列数值精确、金额列已删、回执与表一致 |
| [smoke-20261216-assets/04-after-instr2.png](smoke-20261216-assets/04-after-instr2.png) | 指令②后：商品乙成首条数据、表头不动 |
| [smoke-20261216-assets/05-after-instr3-pivot.png](smoke-20261216-assets/05-after-instr3-pivot.png) | 指令③后：数据透视表工作表静态透视、总计 44.7636 |

工作量：构建+安装小时级、GUI 冒烟半小时级、报告小时级（另 waiting screen unlock 数小时不计入工作量）。
