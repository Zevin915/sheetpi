# 简表 SheetPi

基于 [Univer 开源版](https://github.com/dream-num/univer) 的本地电子表格（桌面 + 网页）。无协同、无账号、纯本地。

> **对外定位（2026-12-04 定稿，详见 [定位与官网原则.md](../sheetpi-site/定位与官网原则.md)）**：
>
> 简洁、原生 AI 的电子表格。三句话概括 —— **简洁**（常用的一键直达，其余收起来，54 个开关随你关）、
> **原生 AI**（不是外挂侧栏，侧栏 / 语音 / 悬停建议都直接操作眼前这张表）、
> **一个 DeepSeek Key 全家桶**（对话、实时语音、语音播报、联网搜索、读链接）。
>
> 为什么做：**我不再需要那么复杂的表格了，但我离不开表格。** 已经有很多办公 Agent 能改表格，
> 但 Agent 是「替你改表格」，SheetPi 是「表格自己听得懂」——AI 在表里不在表外、过程看得见、
> 一按 ⌘Z 就回去、文件不出你的电脑。而真正需要 AI 帮忙的表（工资、客户名单、未发布财务数据）
> 恰恰是最不能上传的。
>
> **官网与 README 的文案都按这份定位写，改文案前先读那一份**；本 README 是工程视角，两者不冲突。

> 定位（工程视角，2026-11-30 更新）：桌面 Web 优先；AI 助手/AI 伴随/语音/页面已实现；桌面版（Tauri）：macOS 版（Apple 芯片）已能打出安装包，Windows 版待打。最近一轮工作（2026-11-25 至 11-27）：新增 AI 伴随、查找替换、导出 CSV 等一批日常功能，语音助手完成第一轮运行验证并修复，随后语音识别全部改走 DeepSeek（不再用浏览器自带的识别接口，审计 5.5 解决，见 [语音助手方案.md](语音助手方案.md) §13），再做联网搜索（见 [AI能力设计.md](AI能力设计.md) §41）、图表四件事与暖色系配色调整（同文 §42）、`App.tsx` 架构拆分；2026-11-30 实时对话改走页面内监听、可打断（本机语音网关移除），并加了桌面测试包（见 [语音助手方案.md](语音助手方案.md) §14）；2026-11-25 至 11-26 的记录见 [独立审计报告-2026-11-23.md](独立审计报告-2026-11-23.md) 的 §13–§15；此前按独立审计报告做的修复与验收见同文 §13、§14。

## 装机

```bash
pnpm tauri build --bundles app            # 出 src-tauri/target-release/release/bundle/macos/SheetPi.app
bash scripts/install-app.sh               # 装进 /Applications（先装新、确认到位、再移旧的；每步校验）
```

从 SheetX 改名后第一次装：**打开 SheetPi 之前**先跑 `bash scripts/migrate-app-data.sh`（把旧数据目录拷到新名字下；SheetPi 开着时它会拒绝运行）。

`install-app.sh` 的三条规矩来自 2026-12-04 的一次事故：手敲时先 `mv` 旧的进废纸篓、再 `ditto` 新的，`ditto` 失败，而 `mv` 到 `~/.Trash` 的写入被沙箱吞了（回显成功但文件没落盘）——结果 `/Applications` 里没有了、构建产物也没了（靠仍在的二进制和 dist 重打了两分钟）。所以：先装新的再处理旧的；不直接 `mv` 到废纸篓，交给 Finder 并回读确认；每步核对文件在不在，不信任返回码。

### 标志 / 图标（2026-12-04 起与官网同一套）

应用图标和官网 `../sheetpi-site/assets/logo.svg` 是同一图形：**绿圆角方块 + 白色 π（三段横杠=表格单元格、两条腿）+ 极淡白格子线**（色值 `#2CBD82 → #0A7A52`）。之前的绿底白 X 已弃用。

**唯一修改入口**：`scripts/make-logo.py` 里的 `art()`（以及顶部颜色/几何参数）。不要手改生成物。改完按顺序跑：

```bash
python3 scripts/make-logo.py --icons   # 写两个 SVG → 渲染 logo-1024.png → pnpm tauri icon 生成全套 16 个图标
pnpm build                              # 更新 dist/ 里的 logo-mark（浏览器标签图标）
CARGO_TARGET_DIR="$PWD/src-tauri/target-release" pnpm tauri build --bundles app && bash scripts/install-app.sh
```

生成物：`src-tauri/icons/logo.svg`（母版，1024 画布、824 方块居中）、`src/assets/logo-mark.svg`（方块占满画布，UI 用）、`src-tauri/icons/logo-1024.png`（渲染位图）、`src-tauri/icons/` 其余 16 个（`pnpm tauri icon` 出，macOS `icon.icns`、Windows `icon.ico`）。渲染用无头 Chrome，已加 `--no-sandbox`——不加会 SIGTRAP 崩溃（macOS 上偶发）。

## 改名说明（2026-12-03：SheetX → SheetPi）

品牌改名。**用户看得见的名字全部改了**：窗口标题、Dock / 访达里的应用名（`SheetPi.app`）、徽标、语音面板、帮助中心、确认框、AI 自称、手册标题、`.dmg` 文件名。

**内部标识也一并改了**（用户说“以后更麻烦”，所以不留尾巴）：

| 标识 | 旧 | 新 |
|---|---|---|
| bundle id | `com.hz.sheetx` | `com.hz.sheetpi` |
| localStorage 键前缀 | `sheetx.*` | `sheetpi.*` |
| IndexedDB 库名 | `sheetx-secrets` / `sheetx-chat` / `sheetx-pages` / `sheetx-logs` / `sheetx` | `sheetpi-…` / `sheetpi` |
| 调试钩子 | `window.__SHEETPI__` | `window.__SHEETPI__` |
| 环境变量 | `SHEETPI_URL` / `SHEETPI_TEST_*` / … | `SHEETPI_URL` / `SHEETPI_TEST_*` / … |
| Tauri 命令 / 事件 | `sheetx_close_guard`、`sheetx://open-requested` … | `sheetpi_close_guard`、`sheetpi://open-requested` … |
| Rust crate / lib | `sheetx` / `sheetx_lib` | `sheetpi` / `sheetpi_lib` |

**数据不丢**——两道迁移：
1. **应用内**（`src/storageMigrate.ts`，启动时在渲染前跑）：把 `sheetx.*` 的 localStorage 键和 5 个旧 IndexedDB 库搬到新名字下，搬完删旧的。新名字下已有数据时不覆盖。
2. **系统层**（WebKit 的数据目录跟着应用名走，改名后也变）：装新版时跑 `scripts/migrate-app-data.sh`，把旧目录拷到新名字下。
   实测（2026-12-04）WebKit 的数据目录有**两套命名**，这次改名两套都变了，脚本两套都迁：
   - `~/Library/WebKit/<二进制名>/`（`sheetx` → `sheetpi`）：**真正的 localStorage + IndexedDB**，Key、对话、技能在这里
   - `~/Library/WebKit/<bundle id>/`（`com.hz.sheetx` → `com.hz.sheetpi`）：只有部分 IndexedDB
   - 另有 `~/Library/Caches/` 下同名两套、`~/Library/Preferences/<bundle id>.plist`

   脚本“新目录已有数据就不覆盖”——所以**必须在 SheetPi 第一次启动之前跑**；SheetPi 开着时脚本会拒绝运行。

**故意保留旧名的地方**（批量改名不要再动它们）：`storageMigrate.ts` 里的源名字；`aiPrefs.ts` 里旧默认唤醒词 `"你好 SheetX"` 的迁移判断。

**项目目录也改了**：`xlsx/sheetx` → `xlsx/sheetpi`（`.venv` 已重建，旧 venv 的脚本里写死了旧路径）。

**唯一没改的：`src-tauri/`。** 这是 Tauri CLI 硬编码的约定——它只认这个名字，没有任何参数或环境变量能改（查过 CLI 二进制里的字符串：全是 `src-tauri`）。它是 Tauri 生态的通用目录名，不是品牌名，所有 Tauri 项目都长这样。历史文档（交接文档、进度记录、审计报告）只在顶部加了一句改名说明，正文不动。

## 运行

```bash
pnpm dev                          # 开发（默认 5188；strictPort）
pnpm build                        # 生产构建（dist/，base 为相对路径）
```

自动化测试（需 dev server 存活）：

```bash
.venv/bin/python3 scripts/e2e.py   # 浏览器端到端（含智能侧栏/语音/页面/图表），433 项。自带静音，可以直接跑
SHEETPI_URL=http://127.0.0.1:5188/ .venv/bin/python3 -m pytest audit-tools/probes/test_batch_ops.py -q  # 批量区域操作：引擎事实 + 任务层（需 dev server）
pnpm tsx scripts/test-convert.ts   # xlsx 转换回环
pnpm tsx scripts/make-pivot-fixtures.ts && pnpm tsx scripts/test-pivot-package.ts # 透视夹具生成 + 整包接线校验器（校验器对黄金参照/POI 样本不误报；F4 多缓存缺陷已修复，断言已翻转）
pnpm tsx scripts/test-pivot.ts   # 透视 A 保真场景矩阵（T1-T12 + P5-P10；T13 在 src-tauri 的 cargo 单测）
pnpm tsx scripts/test-pivot-create.ts # 透视 B 创建：PB-0/PB-1 模型与 XML 写出器 + PB-3 聚合/渲染/缩进/撤销联动/刷新 + PB-2 解析
pnpm tsx scripts/test-pivot-getpivotdata.ts # 透视 B GETPIVOTDATA：中/英文标签匹配（值标题/源字段名/小计/总计）、扫描上限、注册覆盖
pnpm tsx scripts/make-pivot-a-check.ts # 透视 A 目验包：生成 A-T3/T5/T6/T8/T10 五份产物到 public/test-assets/pivot/a/
# 透视的 e2e 段是 15.7 / 15.7c 系列（导入提示条、创建 UI、AI 任务、另存回读、导入共存，见 scripts/e2e.py）；
# 它吃 public/test-assets/pivot/ 下的夹具——夹具不入库：合并 main 后（新 worktree）跑 e2e 前先 pnpm tsx scripts/make-pivot-fixtures.ts 生成，连同 make-test-xlsx / make-big-xlsx。
pnpm tsx scripts/test-regressions.ts # CSV/公式/日期/主题色/大纲/筛选/外链/批注/校验/保护/定义名/条件格式/图片/图表/网格线/透视检测
pnpm tsx scripts/test-regress-markdown.tsx     # AI 回复的 Markdown 渲染（含流式输出时的半截内容）
pnpm tsx scripts/test-regress-assistant.ts     # 智能助手：权限、任务风险、语音确认词、页面沙箱、能力手册
pnpm tsx scripts/test-batch-ops.ts             # 区域批量操作：纯函数、任务登记项、i18n 对称、接线源码守卫
pnpm tsx scripts/verify-batch-ops-remap.ts    # 区域批量操作：整行/整列移动后分组重映射的穷举核对（映射连续的情形全对、撤销回原区间、被带走一部分时留下的那段不能最短；不对则 exit 1）
pnpm tsx scripts/test-regress-files-summary.ts # 文件读写：CSV 显示值、会话恢复、写回冲突检查、加密文件、多文件拖放
pnpm tsx scripts/test-companion.ts             # AI 伴随纯逻辑：悬停识别、建议、单元格命中校准、冷却
pnpm tsx scripts/test-companion-prefs.ts       # AI 伴随设置：默认值、旧存档补齐、读写往返
pnpm tsx scripts/test-daily.ts                 # 日常小功能：导出 CSV、Σ 自动求和、撤销/重做与行高列宽接线
pnpm tsx scripts/test-feature-toggles.ts       # 设置 → 功能显示：注册表 key 不重复、源码里每个开关都在注册表里、旧偏好兼容、开关相互独立、细分开关跟着总开关成族
pnpm tsx scripts/test-chart-wizards.ts         # 图表/汇总向导：合并大标题不算表头；图表位置、摆放不重叠、拖动吸附与间距、聚合方式、挪动后存回 xlsx、暖色系前几色分得开且看得见、新建图表大小随可视区域变
pnpm tsx scripts/test-search.ts                # 查找替换：匹配口径、三个选项、替换写回类型
pnpm tsx scripts/test-sheets-panel.ts          # 工作表面板：重命名校验、副本名、上移/下移
pnpm tsx scripts/test-voice.ts                 # 语音：确认词判定、噪声过滤、断句器、唤醒词匹配、打断检测、朗读文本整理
(cd src-tauri && cargo test)            # 原生 Rust/DuckDB/稀疏窗口/关闭前检查，另有 ignored 基准
(cd src-tauri && cargo test --release native_1m -- --ignored --nocapture)  # 1M 原生基准
pnpm tsx scripts/make-test-xlsx.ts # 生成测试样例 test.xlsx
pnpm tsx scripts/make-big-xlsx.ts  # 生成 e2e 大文件 big.xlsx
.venv/bin/python3 audit-tools/probes/verify_fixes.py   # 一键跑完上面的 Node 测试、架构校验、审计探针和文字对比度检查（见 audit-tools/README.md）
.venv/bin/python3 audit-tools/probes/visual_audit.py  # 视觉走查：6 个主题逐个界面量文字对比度、查布局问题、截图（约 7 分钟）
# 正式构建上的冒烟（没有调试入口，用真实键鼠建图、滚动、缩放，验证图表跟随）：先打包到临时目录并起静态服务，跑完把服务停掉
pnpm exec vite build --outDir audit-tools/.work/dist-prod-overlay --emptyOutDir && (python3 -m http.server 5197 --bind 127.0.0.1 --directory audit-tools/.work/dist-prod-overlay &)
SHEETPI_URL=http://127.0.0.1:5197/ .venv/bin/python3 audit-tools/probes/prod_overlay_probe.py
```

桌面版安装包的打法和现状见下面「桌面版打包」一节。

## 桌面开发（Tauri）

```bash
# 开发：前端改动 HMR；只有 Rust 改动才增量编译
# 不需要每次打 dmg；首次/依赖变化会慢一些
pnpm tauri dev

# 测试 1M/原生性能：用 release 开发模式（不要用 debug 测大数据）
pnpm tauri dev --release

# 打安装包（见下面「桌面版打包」）
pnpm tauri build
```

- 当前 `beforeDevCommand` 会启动 5188；如果已有 dev server，先停掉再跑 `pnpm tauri dev`。
- debug 构建适合改 UI，但 1M 原生解析可能慢 10–20 倍；性能测试必须用 `--release`。
- 桌面原生大数据：Tauri 菜单外的「原生」按钮（仅桌面显示）→ 选 xlsx → `native_open`/`native_page`/`native_xlsx_query`。
- 原生命令已支持 1M：2026-11-30 实测——纯 Rust 解析约 3.3s、`COUNT(*)` 约 0.9s（`cargo test --release native_1m -- --ignored --nocapture`）；在打包后的桌面应用里从点开到首屏约 3.5s（桌面探针 D7）。解析在后台线程跑，期间界面不冻（心跳断言 `uiAliveDuringParse`）；弹窗立刻出来、显示已用秒数。5 万行约 0.5s、10 万行约 0.9s。历史：11-25 记的“约 1.9s”和 11-30 白天测到的 9.6s 都不对——前者是纯解析时间，后者是 `native_open` 当时还是同步命令、在主线程上解析（整个窗口冻住），改成后台线程后回到 3.5s。

### 桌面版打包

- **产品名与文件名**：应用叫 `SheetPi`——窗口标题、菜单栏、`SheetPi.app` 都不再用中文名。对外发布的安装包统一命名为 `SheetPi-v<版本号>-<平台>-<架构>`，例如 `SheetPi-v0.1.0-macOS-arm64.dmg`；Windows 版计划叫 `SheetPi-v<版本号>.exe`。Tauri 自己生成的名字是 `SheetX_0.1.0_aarch64.dmg`，打完后另存一份改名即可：
  ```bash
  pnpm tauri build
  mkdir -p dist-desktop && scripts/clean-dmg.sh src-tauri/target/release/bundle/dmg/SheetPi_*_aarch64.dmg dist-desktop/SheetPi-v0.1.0-macOS-arm64.dmg
  ```
  最后一步是 `scripts/clean-dmg.sh`（2026-11-30 新增）：打包工具会在镜像里放一个卷图标文件 `.VolumeIcon.icns`，它本来是隐藏的，但访达开了「显示隐藏文件」时，镜像窗口里会多出一个灰色的图标。脚本把它和卷上的“自定义图标”标记去掉，窗口布局和「应用程序」快捷方式原样保留；代价是挂载后的磁盘显示通用的白色磁盘图标。
- **版本号**：`0.1.0`，写在三处，改的时候一起改：`package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`。
- **应用图标**：绿圆角方块 + 白色 π（2026-12-04 起与官网同一套；之前是绿底双色 X）。矢量母版是 `src-tauri/icons/logo.svg`，全套图标（macOS 的 `icon.icns`、Windows 的 `icon.ico`、各尺寸 png）都由它生成：
  ```bash
  python3 scripts/make-logo.py --icons   # 图形的几何和颜色只在这个脚本里定义，要改先改它
  ```
  标题栏左上角的标志和浏览器标签页图标用的是同一个图形（`src/assets/logo-mark.svg`，同一个脚本生成）。规范见《DESIGN-SPEC.md》§1.1。
- **macOS（已跑通，2026-11-27）**：`pnpm tauri build` 首次约 6 分钟（要编译 DuckDB），产物在 `src-tauri/target/release/bundle/`：`macos/SheetPi.app`（75 MB）和 `dmg/SheetX_<版本>_aarch64.dmg`（约 43 MB）。目前只有 Apple 芯片版本；要出 Intel 版或通用包，先 `rustup target add x86_64-apple-darwin`，再 `pnpm tauri build --target universal-apple-darwin`。
  - **在用户自己的终端里跑，不要在 WorkBuddy 里跑（2026-11-30）**：`.dmg` 这一步在 WorkBuddy 里打不出来——它给每个 bash 子进程注入的 `BASH_ENV` 会把沙箱的 `grep` shim 放回 PATH 最前，`bundle_dmg.sh` 找中间镜像就失败；绕过之后又卡在 Finder 的 AppleScript（没有“控制 Finder”的自动化权限，报 -10004）。`SheetPi.app` 本身能打出来。另外 WorkBuddy 自带的 Node 22 也不对，见上面「测试基线」。
  - **想同时保留测试包**：给正式包用独立的 target 目录——`CARGO_TARGET_DIR="$PWD/src-tauri/target-release" pnpm tauri build`，产物在 `src-tauri/target-release/release/bundle/`，不会覆盖 `target/release/bundle/macos/` 里的桌面测试包（首次要全量编译 Rust，约 9 分钟）。
- **Windows（待打）**：`tauri.conf.json` 的 `bundle.targets` 目前只有 `dmg`、`app`，要加上 `nsis`。`.msi` 和 `.exe` 都在 Windows 上打（官方文档：WiX 只能在 Windows 上运行，交叉编译只支持 NSIS 且是兜底方案），计划在 Windows 虚拟机里做。
- **窗口**：宽高按逻辑像素配置（1360×880，最小 960×600），系统的显示缩放会自动换算。启动时窗口先不显示，等程序量好屏幕：放得下就居中；放不下（扣掉菜单栏、程序坞 / 任务栏后不够）就先缩到屏幕以内、贴到左边缘再最大化，然后才显示。窗口可以随意拖拽缩放。
- **麦克风**：`src-tauri/Info.plist` 里写明了用途（打包时合并进应用的 Info.plist）。macOS 应用缺这一条，第一次申请麦克风就会被系统结束进程。
- **用 SheetPi 打开（文件关联，2026-11-27）**：应用向系统声明了能打开 `.xlsx` 和 `.csv`（`tauri.conf.json` 的 `bundle.fileAssociations`）。`rank` 是 `Alternate`：SheetPi 只出现在访达右键的「打开方式」里，**不会自动变成默认应用**；想设成默认，在访达的「显示简介 → 打开方式」里选 SheetPi 再点「全部更改」。右键 → 打开方式 → SheetPi、把文件拖到应用图标上，都会把文件交给应用：应用没开着就启动并打开它；已经开着就在原窗口里新开一个标签并切过去。系统交来的文件先在 Rust 里排队，前端恢复完上次的标签后取一次，之后每收到通知再取一次（`src-tauri/src/lib.rs` 的 `OpenQueue`、`App.tsx` 的 `takeSystemOpenFiles`），每条路径只打开一次。Windows 版的文件关联由安装包注册、文件路径从启动参数进来（代码已写，要等打了 Windows 包才能验证）。旧版 `.xls` 不在关联里。放在以点开头的目录（如 `.work/`）里的文件读不了，会提示「打开失败：forbidden path」——这是文件白名单的安全默认（隐藏目录不匹配），没有改。探针：`audit-tools/probes/open_with_probe.py`。真机上验证过（2026-11-27，另起一份构建目录里的应用、隔离数据）：应用没开着时把 xlsx 交给它会启动并打开，开着时再交来 csv 会在原窗口新开标签。
- **DeepSeek Key 的保存**：桌面版不经过系统钥匙串。加密密钥和密文都存在应用自己的数据里（`~/Library/WebKit/sheetpi/`），填一次就一直有效，直到在设置里点「清除」。从更早的版本升级时需要重新填一次 Key（旧版留下的“钥匙串版”存档会在启动时删掉；钥匙串里那条「SheetPi WebCrypto Master Key」不会再被访问，可以手动删掉）。能登录你这个 Mac 账户的人能还原出 Key。
- **签名**：没有 Apple 开发者证书，打出来的是本机临时签名。自己在这台机器上用没有影响；拷给别的 Mac 会被 Gatekeeper 拦下（未签名、未公证）。Windows 版没有代码签名证书时，安装会有 SmartScreen 提示。自动更新没有做。
- **自动更新（还没做；做法 2026-11-30 按官方文档核实）**：用 Tauri 官方的更新插件就能做到“启动后检查 → 有新版在界面上提示 → 点一下下载、校验、安装、重启”。要做的东西：
  - 应用侧：加 `tauri-plugin-updater`（Rust）和 `@tauri-apps/plugin-updater`（前端），重启用 `@tauri-apps/plugin-process`；权限里加 `updater:default`。`tauri.conf.json` 里打开 `bundle.createUpdaterArtifacts`（打正式包时顺带产出更新包和签名文件），`plugins.updater` 里填公钥 `pubkey` 和检查地址 `endpoints`。
  - 签名密钥：`pnpm tauri signer generate -w <私钥文件>` 生成一对；公钥写进应用，私钥只在打包机上、通过环境变量 `TAURI_SIGNING_PRIVATE_KEY`（和口令 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`）在打包时使用。私钥丢了，已经装出去的应用就再也收不到更新。
  - 放更新包的地方：任何能放静态文件的地址都行（自己的服务器、对象存储、GitHub Releases）；国内用户要选国内能顺畅访问的。每次发版更新一份 `latest.json`（版本号、更新说明、发布日期、各平台的下载地址和签名；平台键形如 `darwin-aarch64`、`windows-x86_64`）。
  - 重启前要先处理没保存的文件（可以复用现在“关闭前检查”的那套握手）。
  - Windows 的更新走安装程序（NSIS 或 MSI），默认 `passive` 模式只显示进度条；装给“当前用户”时不需要管理员权限。macOS 是原地替换 `.app`。
  - 分发给别的机器之前，仍然要先有 Apple 开发者签名和公证（否则第一次打开就被 Gatekeeper 拦下，和更新无关）。
- **验证到哪一步**：2026-11-27 在 13 英寸 MacBook Air（显示缩放“看起来像 1280×832”）上冒烟测试通过——能启动、没有崩溃报告、窗口位置和大小正确（占满菜单栏下方到程序坞上方）、界面完整加载、没有未保存改动时能正常退出。**还没有在桌面壳里验证**：打开 / 保存 / 另存为对话框、「原生」大数据窗口、稀疏模式、页面导出、语音（麦克风权限说明已写入，但没有用真实麦克风测过）。这些等人工试用。
- **用户第一次试用后修掉的问题（2026-11-27）**：图表在正式构建里不跟随滚动和缩放（图层读引擎时走的是只在开发模式存在的调试入口），以及新建的图表太大。从这以后多了一条在**正式构建**上跑的探针 `prod_overlay_probe.py`（16 项：先确认页面里没有调试入口，再用真实键鼠键入数据、建图、滚动、缩放），开发模式下的探针再绿也不能代替它。
- **桌面测试包（2026-11-30）**：打包后的桌面版用的是系统自带的 WebView（macOS 的 WKWebView），和在浏览器里跑的开发页面不是一回事，有些问题只有在真实的应用窗口里才看得出来。桌面测试包和正式包是同一条构建流程，只多两样：Rust 里的测试注入通道（`src-tauri/src/test_hooks.rs`，cargo feature `test-hooks`）和前端调试钩子 `window.__SHEETPI__`（构建变量），正式包两者都没有：
  ```bash
  VITE_SHEETPI_TEST_HOOKS=1 pnpm tauri build --features test-hooks
  ```
  用法：设置环境变量 `SHEETPI_TEST_SCRIPT`（一个 JS 文件的路径）和 `SHEETPI_TEST_OUT`（结果文件），配 `CFFIXED_USER_HOME=<临时目录>` 隔离数据，直接执行测试包的主程序启动（不抢焦点）；应用把脚本反复注入主窗口直到脚本上报 `started`，脚本用 `window.__TAURI_INTERNALS__.invoke("sheetx_test_event", { payload })` 一行一条上报。启动后主窗口会变成“测试窗口”：1100×700、置顶、几乎透明、鼠标穿透（不抢焦点、不挡操作）；测试包还关掉了网页引擎“页面看不见时压慢定时器”的行为，所以窗口被别的窗口挡住时脚本照样正常跑（正式包里没有这两样，也不需要）。**不要用 `open --env` 启动**：2026-11-30 起在本机这条路的 `--env` 到不了进程（测试入口读不到脚本，什么都不会发生；原因没查明），直接执行主程序并显式传环境变量才可靠。锁屏下也能跑（实测 77 项全过），只是定时器偏慢、断言偶发超时不好判读，探针默认在锁屏时退出（退出码 3），`SHEETPI_PROBE_IGNORE_LOCK=1` 可越过。探针：`audit-tools/probes/desktop_probe.py`（进真实桌面窗口跑测试；结果文件 60 秒内不出现就提前结束并说明原因）。铁律：产品代码不得依赖调试钩子——图表图层曾经因为在正式包里依赖它而出问题；`scripts/test-voice.ts` 里有语音模块的源码断言。

## 预览部署

| 入口 | 地址 | 说明 |
|---|---|---|
| 本地 dev | http://localhost:5188/ | 开发用 |
| 内网静态站 | http://100.104.187.20:8747/site/3d585f/ | dl-link 托管 dist/，Tailscale 内网可达 |
| 官网 | https://sheetpi.com/ | EdgeOne Makers 托管 `sheetpi-site/`，全球可用区（不含中国大陆） |
| 官网 www | https://www.sheetpi.com/ | 同一个项目，CNAME `www.sheetpi.com.pages.dnsoe6.com` |

重建内网站：`pnpm build` 即更新 dist。

### 官网部署（sheetpi.com / EdgeOne Makers）

> **发版流程**：完整发版 checklist（版本 bump → 构建 → 静默安装验证 → bundle 交付 → 官网 / app.sheetpi.com/app/ 更新 → Mac dmg）见 [DEPLOYMENT.md](DEPLOYMENT.md)，发版照单走。

**站点产物**：`../sheetpi-site/`（单文件 `index.html` + `assets/`，纯静态，10 个文件约 716 KB）。与应用 `dist/` 是两套东西：官网改 `sheetpi-site/`，别改 `dist/`。

**首次部署**（`edgeone` CLI 已登录 Zevin，APPID 1305378578）：

```bash
cd ../sheetpi-site
edgeone makers deploy . --name sheetpi -a overseas --json
```

- `--name sheetpi` 创建/更新同名项目；`-a overseas` 即加速区域「全球可用区（不含中国大陆）」，此区域绑自定义域名无需备案
- 项目 ID `makers-6mtu6j1rogd5`，默认域名 `sheetpi-puhlcgjh.edgeone.dev`，控制台 `https://console.cloud.tencent.com/edgeone/pages/project/makers-6mtu6j1rogd5`
- `.edgeone/project.json` 记录 Name / ProjectId；`edgeone pages` 是旧别名，用 `makers`
- 默认域名 `*.edgeone.dev` 在大陆访问返回 401（带 token 也一样）→ 必须绑自定义域名

**绑定自定义域名**：CLI 和 MCP 都没有绑域名的接口（`edgeone` 只有 deploy/dev/link/env…，MCP 只有 deploy_folder + account_info），必须浏览器开控制台点：

1. 项目 →「域名管理」→「添加自定义域名」→ 填 `sheetpi.com`，加速区域保持「全球可用区（不含中国大陆）」
2. 先做 DNS 归属权验证：DNSPod 加 TXT，主机 `edgeonereclaim`，记录值 `reclaim-jxhjudltzcnytih2g1htiy9wuxdcq1q0`；等传播（`dig +short TXT edgeonereclaim.sheetpi.com`）后点「验证」
3. 通过后加 CNAME：主机 `@`，记录值 `sheetpi.com.pages.dnsoe4.com`（从 EdgeOne 页面「复制 CNAME」取）
4. 开 HTTPS → 免费证书自动签发部署（CN `sheetpi.com`，RSA 2048，有效期至 2027-03-04，到期前 15 天自动续期）
5. 子域 `www.sheetpi.com`：归属权验证记录的作用范围是「sheetpi.com 以及其子域名」，不用再加 TXT；域名状态变成「已生效」后再从「域名管理」复制 CNAME。DNSPod 加记录：主机 `www`，类型 CNAME，线路「默认」，记录值 `www.sheetpi.com.pages.dnsoe6.com`（**不是**根域的 `sheetpi.com.pages.dnsoe4.com`）。开 HTTPS → 免费证书自动签发（CN `www.sheetpi.com`，TrustAsia DV TLS RSA CA 2025，有效期至 2027-03-04）

**日常更新**：改完 `../sheetpi-site/` 重跑上面那条 deploy 命令即可；域名与证书跟着项目走，不用重绑。

**验收**：

```bash
curl -sS -I https://sheetpi.com          # 200
dig +short CNAME sheetpi.com             # sheetpi.com.pages.dnsoe4.com
curl -sS -I https://www.sheetpi.com      # 200
dig +short CNAME www.sheetpi.com         # www.sheetpi.com.pages.dnsoe6.com
```

本机如走代理导致 `curl` 返回 502，加 `--noproxy '*'` 直连。

当前状态：根域和 www 都已生效、HTTPS 已配置（2026-12-04 实测 `https://www.sheetpi.com` 返回 200）；HTTP 仍返回 200，未强制跳转 HTTPS。

## 下一步计划

见 [待做功能清单.md](待做功能清单.md)（当前权威）；历史规划见 [下一步计划.md](下一步计划.md)（已标注过时）。路线中的重点（Phase 0 已完成初版）：

- 百万行/多工作簿压测与稳定性基线（已完成初测，见 scripts/perf/README.md）
- 帮助中心（顶栏举手按钮）、带索引的功能文档、帮助模式（已完成 v1）
- DeepSeek 智能助手（已实现：任务制读写，删除类操作始终确认，可撤销的任务能在侧栏撤销；调研见 [DeepSeek-API调研.md](DeepSeek-API调研.md)；方案见 [AI能力设计.md](AI能力设计.md)）
- SQLite 本地数据缓存与只读窗口（已落地 MVP）；桌面端原生大数据查询用 DuckDB
- 透视表兼容边界（当前不做完整透视引擎，优先汇总/AI 替代）
- 无 Python 用户的 AI 操作；Windows 桌面版打包与桌面端适配（macOS 版已能打出安装包）

计划文档区分“已实现”和“规划”。当前测试基线（16 套 Node 测试）：转换回环 `test-convert.ts`；数据回归 `test-regressions.ts` 121 项；专项套件 Markdown 渲染 47、智能助手 216、文件读写 112、AI 伴随 105、AI 伴随设置 35、日常小功能 46、图表/汇总向导 72、功能显示开关 38、查找替换 73、工作表面板 30、语音 167；双语相关 3 套：i18n 机制 22（类型缺键/占位符/切换通知）、切换即时生效 7（防“模块加载时求值”这类坑）、语音选项双语 15（英文 the second one / option two 与中文序号都选中对应项）；AI 提示词中文守卫 6（改造前的 1078 个中文片断逐块核对，一个字都不能少——中文变了会打掉 DeepSeek 前缀缓存）

> 规模边界：<50 万格普通；50–100 万格普通+提示；≥100 万格 Tauri 稀疏窗口；SQL 索引 ≤20 万行。详见 [Univer大数据优化.md](Univer大数据优化.md)。

## 功能总览

| 分类 | 说明 |
|---|---|
| 多语言 | 简体中文 / English，设置 → 通用 里切换，**立即生效不用重启**：界面、引擎自带菜单（右键/筛选面板）、AI 提示词与回复、语音播报都跟着变。默认跟随系统（只有系统语言明确是英文才用英文） |
| 文件 | 新建 / 打开 xlsx、csv / 保存（⌘S）/ 另存为 / 最近打开 / 拖拽文件打开 |
| 撤销 / 重做 | 工具栏按钮，和 ⌘Z 同一个撤销栈；无可撤销时置灰 |
| 导出 CSV | 工具栏「CSV」按钮：把当前工作表导出成一份新 CSV 文件（显示值，UTF-8 BOM）；多表工作簿只导出当前表；另存为仍然只能存 xlsx |
| 多文件标签 | 多工作簿标签页，各自保留修改；关闭 / 新建；有未保存修改的标签关闭前会确认；刷新后自动恢复打开的标签（最多 50 个） |
| 自动保存 | 可写回环境（Chrome FSA）定时写回；写回前比对文件的大小和修改时间，被别的程序改过会先询问；CSV 写回真正的 CSV 文本（有数字格式的单元格写显示值），xlsx 写回 xlsx；多表 CSV 拒绝原路径写回并提示另存为 xlsx；否则本地快照备份 |
| 工作表管理 | 面板列出所有 sheet（含隐藏），批量**隐藏 / 取消隐藏 / 删除**，并有**重命名 / 复制 / 上移 / 下移**（改名后图表记录里的表名同步对齐；底部标签拖动排序不支持；右键标签另有引擎自带的颜色、保护等）；删除同样保证至少保留一个可见表 |
| 一键目录 | 生成「目录」sheet 并置于第一个：序号、工作表、链接、状态、数据行数、数据列；点击「打开」跳转；可反复生成 `目录_1` |
| 查找 / 替换 | 按内容、公式文本或显示值查找（百分比、日期、千分位都能搜到）；范围：当前表 / 当前工作簿 / 所有工作簿；下一个 / 上一个 / 取消；生成「查找」结果表（工作簿、工作表、单元格、内容、打开），最多列出 900 条并备注总数；替换与全部替换（全部替换进一个撤销分组，⌘Z 一次恢复）；可选手项：区分大小写、整个单元格匹配、通配符（刷新后保持，`sheetx.search.opts.v1`） |
| 汇总表 | 选中数据区（单格/单行自动扩展）→ 透视式字段布局（行/列/值，可调顺序）→ 公式矩阵写入「汇总表」；精确匹配数字/文本（`ISTEXT/EXACT`/`ISNUMBER`），空分组保留为 `(空白)`；单位元/万/亿、小数位、多值字段、拆分多表、列类别>20 提示、>50 拒绝、表名 `_1/_2` 不覆盖 |
| 数据透视表 | 选区 → 四区弹窗（筛选/列/行/值，实时预览）或 AI 任务 `pivot-create` / `pivot-list` / `pivot-refresh`，在新工作表创建**真透视表**（紧凑布局）；保存后在 Excel / WPS 可刷新、可拖字段；`GETPIVOTDATA` 支持中文标签；实现与边界见 `docs/pivot-b-report.md` 与下面「已知边界」的透视小节 |
| 描述统计 | 每列输出计数/缺失值/去重/最小/最大/求和/均值/中位数/众数；重名 `描述统计_1` |
| 日期提取 | 选中日期列 → 年（YYYY）或年月（yyyyMM），放到右侧新列或最后一列；输出**数值**；非日期逐行提示；这一列大多是没有日期格式的普通数字（如金额）时拒绝执行并提示 |
| 分组 | 行/列持久分组（± 覆盖层、连线），可折叠/展开/删除/展开当前表；插入、删除行时分组范围跟着调整；多级 Excel outline level 双向保留；隐藏行列与 Excel outline 双向兼容 |
| 冻结 | 首行 / 首列 / 冻结到当前行 / 当前列 / 当前行列 / 取消冻结 |
| 求和摘要 | 选中 2 格及以上数值 → 底栏显示求和，自动 元/万/亿，2 位小数+千分位；公式格按显示值计算；Σ 旁的「求和」按钮把 `=SUM()` 写进选区下方 / 右侧（⌘Z 可撤销） |
| 排序 / 筛选 / 文本转数值 / 条件格式 / 重复标记 / 格式刷 / 清除 | 排序在快照层整行搬移，保留公式/样式并平移相对引用；单列扩展整行、纯文本表头识别、降序空值最后、合并拦截；文本转数值保留百分比格式、全角 `＋` 不破坏手机号；条件格式为一次性色阶 |
| 填充 | ⌘Enter 用当前输入填满选区（公式按行平移相对引用）、⌘D 向下填充（公式相对平移）、⌘N 新建、拖拽/双击填充柄 |
| 格式 | 字体字号、B/I/U、颜色/背景（含「无」）、水平/垂直对齐、换行、合并切换、边框切换、数字格式；行高 / 列宽对话框按像素精确设置（行高 10–400、列宽 20–800） |
| 主题 | 浅色、深色、**春·青芽 / 夏·碧波 / 秋·琥珀 / 冬·雪松**；外壳（标题/工具栏/公式栏/底栏）同步换色；深色主题下画布是深底浅字，侧栏、输入框等原生控件同步深色 |
| 极简模式 | 标题栏按钮：只保留工作簿标题，隐藏工具栏、公式栏、右侧工作表按钮、方向舵；状态持久化 |
| 自定义公式（实验性） | `=PIVOT(...)` 分组透视、`=WHERE(...)` 筛选。**主路径仍是一键汇总**；仅 SheetPi 内可用，导出 Excel 前需转值，暂不再优化 |
| 大数据 | 超过 50 万单元格提示内存模式；工具栏 SQL 可把 ≤20 万行选区建成 SQLite 只读索引分页查询；更大数据走直接窗口（不建索引）；多工作簿 LRU 释放快照。桌面端已加原生 calamine + DuckDB 命令（1M：桌面应用里打开约 3.5s、解析期间界面不冻；5 万行 0.5s），Web 方案见 [大数据技术调研.md](大数据技术调研.md) |
| 原生大数据 | Tauri 命令 `native_open`/`native_page`/`native_xlsx_query`：原生解析一次缓存 Range，查询复用缓存；桌面版工具栏的「原生」按钮打开只读窗口（仅桌面显示）；5 万行约 0.5s、1M 约 3.5s（桌面应用内实测；解析放后台线程，期间界面不冻）。桌面版 2026-11-27 起能在 macOS 上打出安装包并启动（见「桌面版打包」）；Rust 层（打开 / 分页 / SQL / 错误路径 / 换文件 / 1M）已于 2026-11-30 在真实桌面壳里验证（桌面探针 D7，16 项）；弹窗界面的渲染没有在桌面壳里看过（它靠系统文件对话框拿路径，自动化点不了） |
| 智能助手 | 顶栏机器人图标打开右侧侧栏（纯对话）：焦点工作表/选区即上下文，流式回复；任务制：模型只选任务（描述统计/汇总/筛选/排序/格式/公式/建图/改图/页面/版面自检/读区域等 49 个，见 `src/tasks.ts`），由应用执行；改图表走原地更新（类型 / 范围 / 系列 / 堆叠 / 聚合 / 外观都能改，位置和大小也能改，id 不变，不删除重建）；权限三档（问答只读/审批/自主），其中删除类任务（删除工作表、图表、动画、页面，删除行列，去重后删除）和保存在任何一档下都要先确认，可撤销的任务能在侧栏撤销；“允许读取整表”默认关闭，此时 AI 读表只限选区范围；能截取表格和图表给模型看，截图时可按需缩放（比例由 AI 判断，或 fit 刚好装下已用区域；只影响这一次，截完恢复）；回答 Markdown 渲染（表格/代码可复制）；对话保存在 IndexedDB（可在设置里关掉；多会话/归档/切换）；技能中心（Markdown 技能、勾选注入、对话创建、/技能 @表 #表!区域 引用）；自动/手动压缩；底部状态栏显示今日 token/估算费用/余额/上下文占比；e2e 可用 `__SHEETPI__.agentMock` 注入 mock |
| AI 伴随 | 鼠标停在图表、图片、页面、数据区域、表头、功能按钮上达到设定时长（默认 2 秒，可设关 / 立即 / 2 秒 / 5 秒）后，旁边浮出一条小浮条给可点的建议；点一下等于替用户在侧栏发一条带引用的话，照常走权限确认、可撤销；“加入对话”只把引用放进输入框，“介绍这个功能”就地显示帮助文字；只是停留不调用模型、不产生费用；最近停留的对象可写进环境上下文和 `get_context`（开关“把停留位置告诉 AI”）；防打扰：离开后 60 秒内不再自动弹、点了建议 5 分钟、“不再提示”本次打开期间；设置在“设置 → 智能 → AI 伴随”，可整体关闭或按对象类型开关 |
| 联网搜索 | 聊天输入框上方的「联网」按钮，或 设置 → 智能 → 联网搜索与阅读链接（默认关闭）。打开后遇到新闻、价格、版本这类时效性问题、或消息里有链接时，AI 自动联网搜索 / 打开链接再回答；回复上方显示搜了哪些关键词、来源链接（可点开）、搜索和打开次数、引用条数。搜索和抓取由 DeepSeek 服务端完成（`deepseek_web_search`、`deepseek_read_url`），不另收搜索费、只算 Token，打包成桌面端后同样可用；目前仅 deepseek-flash 支持。网络内容可能有误，写进表格后请核对来源和日期 |
| 元数据 | 顶栏“结构”打开面板（只读）：工作表/数据区域/表头行与置信度/字段名/类型/非空率/样本；每 700ms 自动刷新；“AI 看到的结构”页签展示发给模型的摘要 |
| 可读性 | 六个主题的可见文字对比度都不低于 4.5:1（大字 3:1），由 `visual_audit.py` 检查；取值和规则见 [DESIGN-SPEC.md](DESIGN-SPEC.md)。侧栏和结构面板里还有不少 9–10px 的小字，没有放大 |
| 智能设置 | 设置 → 智能：API Key（AES-GCM 加密保存/清除/记住此设备；桌面版不经过系统钥匙串，填一次一直有效）、模型、权限模式（问答只读/审批/自主）、回答风格、语言、默认操作域、是否允许读取整表、是否显示工具调用过程、关闭侧栏后是否保留对话、追加系统指令、查看内置提示词；连接状态显示在侧栏顶部；DeepSeek 暂未开放第三方账号登录 |
| 透视保真 | 含 pivot 文件保存时回填原始 pivotTable/pivotCache 部件与关系：未编辑逐字节回注；编辑后回注并给缓存补 `refreshOnLoad="1"`（Excel / WPS 打开自动刷新）；有剔除项（透视图/切片器/日程表等）时手动保存先弹清单确认、自动保存跳过本轮；整包自检失败输出剔除全部透视部件并提示。详见 `docs/pivot-a-report.md` |
| 帮助 | 设置旁 ? 帮助中心：分类索引、搜索、示例、快捷键；帮助模式悬停/点击控件显示说明并阻止误触 |
| 使用日志 | 记录启动/关闭、工作簿打开/新建/关闭/切换、工作表增删隐藏、命令、AI 请求/工具/错误、功能入口；只记名称/区域/耗时，不记内容与 Key；IndexedDB 保留 7 天，设置 → 通用可导出 JSON / 清空。存储选择见 [日志与本地数据.md](日志与本地数据.md) |
| 设置 | 功能显示开关 54 个，分文件 / 数据处理 / 格式栏 / 界面与顶栏四组：工具栏按钮、格式栏各组按钮（总开关加字体字号、粗斜下划线、格式刷、颜色、水平 / 垂直对齐、自动换行、合并、边框、清除、数字格式 12 个细分开关）、公式栏、语音助手麦克风、帮助、极简、全屏、底栏求和 / 缩放 / 网格线、滚动方向盘、工作表边导航等；隐藏按钮不影响快捷键，「恢复全部默认」恢复全显。另有图标大小、主题、悬浮菜单收起速度、默认打开说明、快捷键速查 |
| 查找/目录链接 | 写入 xlsx 原生内部超链接，Excel/WPS 可点击；应用内打开/刷新后从文件还原跳转映射 |
| 图表集合 | 一键把所有图表整理到「图表集合」：按来源表从上到下、同表每行 2 个、超出换行，标题编号、统一 480×300、无网格线；工具栏按钮 |
| 图表 | 导入 xlsx 内嵌图表（暂不支持的类型会提示；导入的图表可以删除）；新建图表的大小按表格可视区域算（屏幕上约占可视宽 42%、高 58%，随缩放比例换算；AI 建的和界面向导建的一致）；新建的图表自动避开同一张表上已有的图表和数据（上下排时留间距，导入的图也不会被压住）；拖动图表时靠近别的图表的边 / 中线或网格线会自动对齐（紧挨着放留间距、显示参考线、Esc 取消），位置随文件保存；工作表缩放时图表和图片跟着缩放；选区上方有合并的大标题时向导自动跳过、并用它做图表标题；组合图柱/线同时开数据标签时不再互相压住；配置弹窗用迷你图表缩略图 + 紧凑标签页（数据/标签/坐标轴/图例）；选区创建柱状（横向开关）/折线/饼图/圆环/面积/热力图/气泡图/组合图，弹窗左右分栏、手动选分类轴/数值系列、数据范围扩展（类似 Ctrl+A，扩展后不自动选字段）、实时预览，重复分类自动聚合；数值列求和，字符/分类列自动计数；左栏按标签页卡片化；文本/数值字段用蓝/橙底色区分，可放入单独工作表（图表、图表_1…），标签位置/小数位/单位、组合图柱/线标签分别设置、副标题、图例固定位置（上下右外/左上右上内、图标选择、可选边框、标签文本可改）、轴标题逐轴开关、刻度单位与标签单位联动、整数刻度不显示 .00、组合图固定最多 2 个系列：主轴柱状、次轴折线，可一键切换主次轴；单格选区自动扩展数据区；右轴标题/格式；分组/堆积/百分比/横向；热力图色阶、气泡图 Y+大小双数值；ECharts 叠加显示、显式移动模式；图表+图片混合 drawing 同时显示/保存；导入/新建图表可编辑类型/标题/数据范围/配色/图例/数据标签/轴标题；chartsheet 保存保留（应用内暂不显示） |

## 界面布局（三行 · 现代简约）

```
第 1 行：SheetPi 徽标 | 多工作簿标签 + ➕ | …… 自动保存开关 [状态] 🗕极简 ⚙设置
第 2 行：全部功能按钮（文件、筛选、数字、排序、汇总、目录、查找、工作表管理、日期、数据工具、格式）
第 3 行：名称框 + fx 公式栏（可展开）
下方：表格画布 + 底部状态栏（选区求和胶囊）
```

- 按钮统一图标化、无边框 ghost 风格，悬停提示；图标大小可调
- 右侧贴边：前一个/后一个/第一个/最后一个工作表按钮（可设置隐藏）
- 右下角悬浮球：悬停展开方向舵，距中心越远滚动越快，移出缩回；四周三角键跳转已用区域上下左右
- 极简模式：仅保留第 1 行

## xlsx 兼容说明

- 样式/数字格式/合并/边框/行列尺寸经 exceljs 双向转换；Excel 常见的 theme+tint 颜色按主题色板还原
- 共享公式从属格按主格公式相对平移导入；日期时间保留小数天
- **分组**写为标准 Excel outline（`outlineLevel`、`hidden`、`outlinePr`），多级 level 保留，Excel/WPS 显示原生 ±
- **目录/查找的「打开」**写为 OOXML 内部超链接（`<hyperlink location="'Sheet'!A1">`），分享后 Excel/WPS 可点；打开文件时再解析超链接还原应用内跳转
- 隐藏工作表写入 `state="hidden"`，打开时还原
- autoFilter、外部超链接、批注、数据校验、定义名、工作表保护随 xlsx 双向保留
- 图片 base64/锚点随 xlsx 双向保留，应用内显示
- 图表解析 `xl/drawings` 锚点 + `xl/charts` 系列/分类，ECharts 叠加；图表弹窗手动选分类轴/数值列并实时预览；保存回填原始或新建 chart/drawing 部件
- 边界：跨工作簿查找链接不可移植；chartsheet 保存保留、应用内暂不显示；高级样式（趋势线/误差线）暂未覆盖

## 已知边界

- xlsx 高保真导入导出属 Univer Pro；开源版 + exceljs 覆盖常用样式
- 写回原文件依赖 File System Access API（Chrome/Edge）；否则提示后下载
- CSV 只支持单表写回；多表时请另存为 xlsx
- 深色主题用 Univer `darkBlueTheme` 同步画布，并把表格默认文字改成浅色；四季主题画布保持默认
- 格式刷已补数字格式/换行/四边一致边框；混合边框不复制
- 无协同 / 打印 / 宏；透视表已支持创建、保真与 GETPIVOTDATA（见下面「透视表已知限制」）；AI 助手/语音/页面已实现（见 AI能力设计.md）；桌面版 macOS 安装包已能打出（Apple 芯片、未签名），Windows 版待打
- 会话恢复最多保留 50 个标签；所有标签的快照合计超过约 50 万格时，只跳过放不下的那个标签并提示是哪一个，其余照常保存；清除站点数据会丢失恢复记录
- 排序是整表重建，排序后不能用 ⌘Z 撤销
- 图表保存的是创建时的数据，单元格改了之后图不会自动更新
- 图表随工作表缩放是整张图按比例变换；放大到 150% 以上是位图放大，会略软
- 桌面端稀疏模式保存前不检查文件是否被别的程序改过（普通模式会检查）
- 标签切换用快照重载，撤销栈不跨文档保留
- 单元格里键入 `-1e999`、`-1e309`、`-Infinity` 这类“负号 + 超出双精度上限”的值，屏幕显示 `-Infinity`，但保存后变成空格（Univer 把它解析成数字类型、值为 null；正数侧的 `1e999` / `Infinity` 存成文本是对的）。触发输入极罕见，没有在引擎写入路径上加拦截；边缘探针 `edge_probe.py` 的 E3b 把它列为已知项

### 透视表已知限制（2026-12-15 B-b 收口）

- 创建：新工作表、单一连续区域源、紧凑布局 v1（大纲 / 表格布局后续）；值字段 1-3 个；不做分组、值显示方式；页字段（筛选区）只写入、不参与计算；大文件（稀疏）模式没有创建入口（AI 任务会拒绝并建议改用 Σ 汇总）。
- GETPIVOTDATA：上游按格子扫描实现，扫描上限 200 行 × 50 列（超大透视表可能 `#REF!`）；多值 + 列字段布局下有两处上游扫描边界——裸总计返回「总计」标签文本、第二值字段查询返回 `#REF!`（单值布局全部正确，见 `docs/pivot-pb7-report.md` §5 问题 2）。
- 导入透视表：带分组、计算字段或值显示方式时不支持应用内重算（`pivot-refresh` 返回不支持；部件仍随保存保留，Excel / WPS 里可刷新）；透视图 / 切片器 / 日程表仅提示不保证保留。

## 结构

```
src/
  univer.ts     Univer 初始化（Sheet core + filter 预设，中文）
  convert.ts    xlsx ⇄ Univer 快照；outline 分组、隐藏行列、内部超链接读写
  files.ts      打开/保存/最近/崩溃备份/会话快照（IndexedDB）/FSA 判定
  numeric.ts    文本转数值纯函数
  text2num.ts   选区批量转换
  charts.ts     图表 drawing/chart XML 解析与保存回填
  AgentSidebar.tsx 智能侧栏（对话/语音两种形态、任务调用、确认、引用、附件、截图）
  tasks.ts      任务注册表（模型只选任务；src/features/taskRunner.ts 分发）
  aiManual.ts / commands.ts / meta.ts  AI 能力手册、命令描述、工作表结构识别
  Markdown.tsx  AI 回复的 Markdown 渲染（表格/代码/流式输出时的半截内容）
  chatStore.ts / keystore.ts / logger.ts / usage.ts  对话记录、密钥加密保存、使用日志、token 用量
  SkillCenter.tsx / skillStore.ts  技能中心
  AnimationOverlay.tsx / animations.ts  动画浮层
  agent.ts      DeepSeek 工具协议与工具定义、system prompt、流式对话、TTS/ASR
  pages.ts / pageStore.ts / PageOverlay.tsx  HTML 页面文档、IndexedDB 持久化、页面浮层（导出/截图桥）
  voiceGateway.ts 语音的文本处理纯逻辑（噪声过滤、唤醒词匹配；文件名是历史遗留，网关客户端已随本机网关移除）
  voiceListener.ts 页面内语音监听（麦克风 → 16k → 能量断句 → DeepSeek 识别；唤醒监听 / 自动对话 / 实时对话 / 麦克风按钮用；实时对话的打断检测也在这里）
  voiceSpeech.ts 朗读文本整理（去 Markdown/代码块、整段念摘要、实时对话按句先播的切句，纯逻辑）
  webSearch.ts  DeepSeek 服务端联网工具的声明、搜索过程整理（关键词 / 来源 / 打开的网页）、历史回传（纯逻辑）
  companion.ts  AI 伴随纯逻辑（悬停对象识别、单元格命中校准、冷却）
  CompanionLayer.tsx AI 伴随浮条（独立浮动层，不抢焦点）
  search.ts     查找替换的匹配纯逻辑（默认 / 区分大小写 / 整个单元格 / 通配符）
  appHelpers.ts 纯函数与常量（A1 解析、工作表名校验、撤销分组、特性开关、文档规模判断等）
  cellRef.ts    单元格地址纯函数（列字母、A1 区域、整行 / 整列写法；appHelpers 原样转发，Node 测试可直接导入）
  featureToggles.ts  设置 → 功能显示的排法：细分开关跟着宿主总开关成族（纯逻辑）
  uiPrefs.ts    界面偏好（图标大小 / 风格）
  ui/           图标与小组件（icons、Popover、DirectionBall、FooterSum、大纲覆盖层、帮助示意图）
  agent/toolRunner.ts  AI 的 8 个工具（原 App.tsx 里的 runAgentTool）
  features/     业务逻辑簇：chartWizard（图表 / 汇总向导、数据查询）、taskRunner（runTask 任务分发）、searchFeature（查找替换）、ops（格式与数据操作）、cmdCtx（命令上下文）、layoutCheck（版面自检）
  modals/       弹窗与面板（图表、设置、汇总、查找、页面、帮助、行高列宽、公式确认）
  popovers/     弹出层（字段菜单、工作表面板）
  ChartOverlay.tsx 图表 ECharts 叠加层
  ChartPreview.tsx 图表弹窗的实时预览
  ImageOverlay.tsx 图片叠加层
  chartView.ts  图表模型 → ECharts option
  chartLayout.ts 图表在表上的位置 / 大小、摆放避让、拖动吸附（渲染与摆放共用，纯逻辑）
  chartWrite.ts 新建图表 → chart/drawing OOXML（含挪动后的锚点）
  help.ts       帮助注册表与按钮标题匹配
  dataStore.ts  SQLite Worker 数据层（sql.js）
  DataQueryModal.tsx 大数据只读 SQL/分页窗口（SQLite ≤20 万行；全 sheet 预览、结果保存/格式化）
  NativeSummaryModal.tsx 稀疏大文件 DuckDB 原生汇总
  limits.ts     统一规模边界（单元格/行数）
  native.ts    Tauri 原生大数据 IPC（native_xlsx_info/query）
  formula.ts    公式相对引用平移（共享公式/排序/⌘D）
  sort.ts       选区排序（快照整行搬移）
  summary.ts    汇总表公式矩阵（精确条件）
  assets/logo-mark.svg  标志（和应用图标是同一个图形，方块占满画布）：标题栏左上角、浏览器标签页图标
  App.tsx       外壳与状态：文档 / 会话 / 持久化、初始化、工具栏与格式栏、表格区，以及上面各模块的接线（4309 行）
  App.css       设计令牌 + 组件样式（含四季主题）
scripts/
  e2e.py        CDP 端到端（433 项，含 8 个语音用例；自带静音：进程级 --mute-audio + 页面加载前拦截音频 API）
  test-convert.ts 转换回环
  test-regressions.ts CSV/公式/日期/主题色/大纲/筛选/外链/批注/校验/保护/定义名/条件格式/图片/图表回归
  test-regress-markdown.tsx / test-regress-assistant.ts / test-regress-files-summary.ts  专项回归（AI 回答渲染、智能助手、文件读写与汇总）
  test-companion.ts / test-companion-prefs.ts / test-daily.ts / test-chart-wizards.ts / test-search.ts / test-sheets-panel.ts / test-voice.ts  专项回归（AI 伴随、日常小功能、图表向导、查找替换、工作表面板、语音）
  perf/         大文件/多工作簿压测（生成资产 + CDP 计时 + 堆观测）
  make-big-xlsx.ts 生成 20k 行 e2e 大文件
  make-test-xlsx.ts 生成测试样例 test.xlsx
  make-logo.py  生成标志：SVG 母版、应用内用的标志、1024 位图，--icons 再生成全套应用图标
  clean-dmg.sh  安装镜像收拾干净：去掉卷图标文件（.VolumeIcon.icns）
audit-tools/    审计与验收工具集：探针、验收脚本 verify_fixes.py、证据（说明见 audit-tools/README.md）
src-tauri/src/native.rs  calamine + DuckDB 原生解析/查询
src-tauri/src/sparse.rs 稀疏 sheet XML 窗口/保存 patch
src-tauri/src/test_hooks.rs 桌面测试包的测试注入通道（cargo feature `test-hooks`，正式包不开）
src-tauri/src/lib.rs  应用入口：窗口适配屏幕、关闭前握手、系统交来的文件排队（OpenQueue）
src-tauri/.cargo/config.toml  Cargo 国内镜像
src-tauri/tauri.conf.json  窗口与打包配置（产品名 SheetPi、版本号、启动时先不显示窗口、文件关联 xlsx / csv）
src-tauri/Info.plist  macOS 权限说明（麦克风；打包时合并进应用）
src-tauri/icons/  应用图标（icon.icns / icon.ico / 各尺寸 png，由 make-logo.py 生成）和母版 logo.svg、logo-1024.png
```

`App.tsx` 在 2026-11-26 做过一轮拆分（9675 → 4107 行，只搬不改，四步逐步合入 main；此后功能迭代又增长到 4309 行，记录见《进度记录.md》）。约定：`App()` 在 `return (` 之前为每个模块构造一个依赖对象（每次渲染重建，等价于原来的闭包捕获），模块里的函数 / 组件开头用一条解构语句取出依赖，函数体和界面逐字保留；`App()` 原位置留一行同名转发（原来是 `useCallback` 的保留同样的依赖数组）。文档 / 会话 / 持久化那一块还在 `App.tsx` 里。拆分冒烟探针是 `audit-tools/probes/split_smoke.py` 和 `split3_smoke.py`。

## 双语 / i18n

**一句话**：中文是类型源头，缺键在编译期就报错；中文版发给模型的内容逐字不变。

```
src/i18n/
  zh-CN.ts     中文语言包 —— 键结构的唯一源头
  en-US.ts     英文语言包 —— 以 typeof zhCN 为类型（经 DeepWiden 放宽叶子）
  index.ts     t() / tf() / tArr() / useT() / setLangPref() / onLangChange()
  types.ts     DeepWiden：键结构不变，字符串叶子放宽
```

几条**必须守的约定**（踩过的坑都在这）：

- **中文包的值不许改**。用户看到的中文必须和改造前一样；更要紧的是 `tasks.ts` / `agent.ts` / `aiManual.ts`
  里发给模型的中文——改了会打掉 DeepSeek 的前缀缓存（命中价约为未命中的 1/50），现有探针也按中文断言。
  `scripts/test-ai-prompt-guard.ts` 逐块核对这些中文，共 1078 个片段。
- **模块级常量里不要写 `t()`**。常量在加载那一刻就求值，之后切换语言不会更新。要么改成函数（`buildXxx()`），
  要么用 getter（`get label() { return t("...") }`）。`scripts/test-i18n-live.ts` 专测这件事。
- **`state` 里不要存翻译结果**，存键再渲染时翻译（状态栏就踩过：存了 `t("app.status.ready")`，
  切语言后还是 "Ready"）。
- **占位符**用 `{name}`；两份语言包占位符名必须一致，`apply_entries.py` 会查。
- **不翻译**：代码注释、单元格内容、工作表名、文件名、`task id`、命令 id、日志 action、字体名
  （微软雅黑/宋体…）、系统语音名称。
- **协议保持中文**：AI 参数值（`万元`/`亿元`）、`[引用区域]` 这类标记、`#VALUE!` 这类错误码、
  自定义公式的关键字——它们不是文案。

验证工具（`audit-tools/probes/`）：

- `bilingual_probe.py`：中英两种语言各开一次，查界面文字/键名泄露/切换是否生效
- `bilingual_sweep.py`：英文模式逐个打开主界面、文件菜单、设置各页签、帮助中心、AI 侧栏、查找面板，
  统计残留中文（7 个界面，当前 0 处）
- `mute_selfcheck.py`：确认测试全程静音没被改坏

## 交互约定

- 工具栏弹层：悬停展开；同一时刻只保留一个；移开后的收起延迟可在设置中选慢/正常/快（1200/760/320ms）；汇总字段菜单打开后保持，移出整个菜单才收起；空间不足时向上翻转并限制高度
- 查找结果落点：先展开折叠分组/隐藏行列，再向上留 3 行、向左留 2 列定位
- 生成表（目录/查找/汇总）默认 26 列 × 至少 200 行，保留空白网格
- 大选区（>500 格）格式栏只更新名称框，不轮询整块样式；底部求和不遍历超大选区
- 关闭最后一个标签固定生成「工作簿1」，名字不在 1/2 间跳动

## 环境坑

| 坑 | 对策 |
|---|---|
| 沙箱代理导致本地端口 502 | 命令前 `NO_PROXY='*'` |
| vite 只绑 127.0.0.1 时 Chrome 解析到 ::1 | `--host ::` |
| 会话结束子进程被杀 | `(nohup ... &)` 脱离；e2e 前确认 server |
| cargo 不在 PATH | `export PATH="$HOME/.cargo/bin:$PATH"` |

## 设计

视觉系统见 [DESIGN-SPEC.md](./DESIGN-SPEC.md)；迭代记录见 [进度记录.md](./进度记录.md)。

- 标志（Logo）：绿圆角方块 + 白色 π（与官网同一套）。规范见《DESIGN-SPEC.md》§1.1，源文件和重新生成的方法见上面「桌面版打包 → 应用图标」。

- 动画与页面方案（评估与路线）：见 `动画与页面方案.md`

## 实时对话（原来的「语音网关」已移除）

语音面板的「实时对话」不再依赖本机语音网关——原来的 `voice-gateway/`（Node 进程 + 令牌）已于 2026-11-30 移除，实时对话改走页面内监听（麦克风 → 能量断句 → DeepSeek 识别），持续聆听、可以随时插话，开「实时」只需要麦克风和 API Key。来龙去脉见 [语音助手方案.md](语音助手方案.md) §5、§14。

- **AI 给出选项时用嘴选**（2026-11-30）：说序号（“第二个”“选 2”“我要第二个吧”）或选项里的几个字（“按资产大类”）都算选中；判断不了时会提示“没听清是哪一项”，不会把这句话当成新问题发出去。之前只认裸序号、其他说法被静默吞掉，界面一直停在“等待确认”。
- **近音纠正**（2026-12-03）：语音识别把字段名写成同音字（“账龄段”→“藏林段 / 降临段”）时，用当前表的字段名和表名当词典按拼音纠正；对话里显示“‘藏林段’我理解为‘账龄段’”并念出来，发出去的是纠正后的文本。本来就对的不动；没有把握（多个候选）不改。
- **重复指令去重**（2026-12-03）：同一句话 8 秒内说了两遍——上一条还在跑就忽略；刚跑完就回“这一句刚才已经做过了。要再做一次，说‘重做’”，不重复建表建图。
- **长任务进度播报**（2026-12-03）：语音模式下多步任务，从第二步起每个任务开始前念一句“正在汇总。”“正在建图。”，不会让用户觉得“怎么不说话了”。正在念别的时不抢。
