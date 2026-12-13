# SheetPi Windows 构建规划

> 目标：在小新的 Windows 11 x64 机器上，从 `~/sheetpi-build/sheetpi-win.bundle` 恢复仓库，打出 SheetPi 的 Windows 安装包（NSIS `.exe`，可选 MSI `.msi`），再按第 6 节做一轮端到端验收。
>
> 基线：`main` @ `3b51190`（2026-12-13 的 WIP 提交），版本 0.1.6；`@tauri-apps/cli` 2.12.4、`tauri` crate 2.12.5、`wry` 0.57.2、Vite 8.3.8、TypeScript 6.0.3。
>
> 可信度约定：标 **[已核实]** 的结论来自对应版本的源码（本机 cargo registry 里的 `tauri-2.12.5`、`wry-0.57.2` 等，以及 GitHub 上 `tauri-cli-v2.12.4` 标签的打包器源码）或官方文档；标 **[待实测]** 的要在小新机上验证。所有耗时都是估计值：没有在 Windows 上实编过。README 记的 Mac 首次全量是 6–9 分钟，这里按慢 2–4 倍估。
>
> 本文只做规划，没有改动任何构建配置或源码。

## 0. 结论先行

1. **不改任何配置就能出包**：`pnpm tauri build --bundles "nsis"`。命令行的 `--bundles` 优先于配置文件 **[已核实]**。不加这个参数的话，现在的 `bundle.targets`（只有 `dmg`、`app`）在 Windows 上一个安装包都不会出，只得到 `sheetpi.exe`。
2. **Windows 专属配置建议放进新文件 `src-tauri/tauri.windows.conf.json`**（Tauri 自动按 JSON Merge Patch 合并 **[已核实]**），macOS 那边零变化。要配的东西只有四样：打包目标、安装器语言和图标、MSI 语言、文件关联。见 1.3。
3. **有两个代码问题建议在给别人用之前修掉**：
   - 文件名按 `/` 切（4 处），Windows 上标签名、最近打开、CSV 表名都会变成整条路径（W1）。
   - 外链用 `cmd /C start` 打开，带 `&`、`|` 的链接会被截断，而且有命令注入面（W2）。
4. **文件关联在 Windows 上的语义和 macOS 相反，需要先拍板**：macOS 是「备选、不抢默认」；Windows 的两种安装器都会直接改写 `.xlsx`、`.csv` 的默认打开方式，除非系统里已经有用户选定的默认程序（W3）。
5. **首轮验收靠人工清单**：桌面自动化探针依赖的 `test-hooks` 在 Windows 上编不过（W5）。浏览器端到端 `scripts/e2e.py` 跑在 Chromium 上，和 WebView2 同内核，值得在小新机上跑一遍。

需要先定的事。最后一栏是没人反对时就照着做的：

| 要定的 | 选项 | 默认做法 |
|---|---|---|
| 出哪几种安装包 | 只出 NSIS；NSIS 加 MSI | 先只出 NSIS，跑通以后再补 MSI |
| Windows 上的文件关联 | 接受当默认程序；不注册；自己写安装器脚本 | 第一轮先不配、照现状装，按 6.1 的 A11 实测后再定（W3） |
| W1、W2 什么时候修 | 出包前修；出包后修 | 先原样出一次包验证工具链，再把 `tauri.windows.conf.json` 和两处修复放进同一个提交，重新出包 |
| 装给谁 | 当前用户；所有用户 | 当前用户，不要管理员 |

## 1. `src-tauri/tauri.conf.json` 审查

### 1.1 现状

| 配置项 | 现值（`src-tauri/tauri.conf.json`） | 对 Windows 的影响 |
|---|---|---|
| `bundle.targets`（L29） | `["dmg", "app"]` | 两个都是 macOS 目标。打包器在 Windows 上对它们只打一行 `ignoring dmg` / `ignoring app` 就跳过，**不出安装包** **[已核实]** |
| `bundle.icon`（L30–36） | 含 `icons/icon.ico` | 够用，详见 1.2 |
| `bundle.windows` | 没有这一节 | 全部走默认值 |
| `bundle.fileAssociations`（L37–54） | `xlsx`、`csv`，`name` 是中文，`rank: Alternate` | `rank`、`role`、`contentTypes` 在 Windows 上不生效；`name` 被当成注册表里的 ProgId **[已核实]** |
| `productName` / `identifier` / `version` | `SheetPi` / `com.hz.sheetpi` / `0.1.6` | 没问题。三处版本号一致（另两处是 `package.json`、`src-tauri/Cargo.toml`） |
| `bundle.publisher` | 没设 | 取 identifier 的第二段，也就是 `hz`，显示为「发布者」**[已核实]** |
| 更新器、代码签名 | 都没有 | 不签名；SmartScreen 会拦从浏览器下载的安装包 |
| `app.security.csp`（L24） | `connect-src` 里同时有 `ipc:` 和 `http://ipc.localhost` | 不用改。Windows 上页面源是 `http://tauri.localhost`，已经在白名单里 |
| `app.windows[0]`（L13–22） | 1360×880、最小 960×600、`visible: false` | 不用改。全是逻辑像素，窗口定位在 `src-tauri/src/lib.rs` 的 `fit_main_window` 里，没有平台分支 |
| `build.windows.staticVCRuntime` | 没设（默认 `true`） | 在链接时把 Rust 这部分的 VC 运行库换成静态的 **[已核实]**。DuckDB 的 C++ 目标文件会不会还依赖 `MSVCP140.dll` 没有核实，出包后按 3.5 查一次（W12） |

### 1.2 逐项结论

**打包目标（nsis / msi）**

| 目标 | 产物 | 默认装到哪 | 要不要管理员 | 备注 |
|---|---|---|---|---|
| `nsis` | `SheetPi_0.1.6_x64-setup.exe` | `%LOCALAPPDATA%\SheetPi\` | 不要 | 安装器界面可以做成中文；卸载器带「删除应用数据」选项 |
| `msi` | `SheetPi_0.1.6_x64_<语言>.msi` | `C:\Program Files\SheetPi\` | 要 | WiX 3 只能在 Windows 上跑；构建机要开 VBSCRIPT 可选功能；界面文字默认英文 |
| `all` | 当前平台支持的全部 | — | — | 在 Windows 上等于 `msi` + `nsis`，在 macOS 上仍然是 `app` + `dmg` **[已核实]** |

- 主程序文件名来自 Cargo 包名，是 `sheetpi.exe`，和产品名 `SheetPi` 无关。
- 建议：**第一次只出 NSIS**（少一次 41 MB 的 GitHub 下载，少一个 VBSCRIPT 依赖）。MSI 作为可选项，跑通 NSIS 之后再补。

**图标**

- `src-tauri/icons/icon.ico` 是有效的 ICO，含 16、24、32、48、64、256 六个尺寸。可执行文件的资源图标和 MSI 的「添加删除程序」图标会自动用它 **[已核实]**。
- NSIS **不会**自动把应用图标用以安装器和卸载器：不配 `installerIcon`、`uninstallerIcon` 的话，用的是 NSIS 自带的默认安装器图标 **[已核实]**。
- 可选的安装器位图：NSIS 的 `sidebarImage`（164×314）、`headerImage`（150×57）；WiX 的 `bannerPath`（493×58）、`dialogImagePath`（493×312）。都是位图文件。
- `Square*Logo.png`、`StoreLogo.png` 只在打 MSIX 或上架商店时用，NSIS 和 MSI 用不到。

**WebView2**

- 当前没配 `bundle.windows.webviewInstallMode`，默认是 `downloadBootstrapper { silent: true }` **[已核实]**：安装时如果机器上没有 WebView2 运行时，就从微软官网下载引导程序并静默安装（需要联网）。Windows 10 1803 以后的系统自带运行时，Windows 11 上这一步实际不会发生。
- 构建期不需要为 WebView2 下载任何东西。改成 `embedBootstrapper`、`offlineInstaller` 才会在打包时下载。
- 应用数据（API Key、对话、偏好、会话恢复点、日志）都在 WebView2 的用户数据目录里：`%LOCALAPPDATA%\com.hz.sheetpi\EBWebView\`。目录名跟的是 identifier，不是产品名 **[已核实]**。**不要改 identifier**，改了等于用户数据全部丢失。
- WebView2 是 Chromium 内核，和 macOS 的 WebKit 不是一套。这个项目里和内核差异有关的条目见第 4 节的 W6，以及第 6 节里标了「Windows 关注点」的地方。

**产品名与标识**

- `SheetPi` 是纯 ASCII。NSIS 和 WiX 对非 ASCII 的产品名不稳，这里不用动。
- 可执行文件的数字版本号和 NSIS 安装包的版本信息都是四段，打包器会自动把 `0.1.6` 补成 `0.1.6.0`；MSI 保持 `0.1.6` **[已核实]**。
- 可执行文件属性里的「文件说明」取的是产品名（`SheetPi`），「公司」取的是 `bundle.publisher`（没设就是 `hz`）**[已核实]**。
- MSVC 目标下 WebView2 的加载库是编进主程序的，安装目录里不用带 `WebView2Loader.dll` **[已核实：`tauri-build` 只在 `gnu` 目标下才拷这个 DLL]**。

**更新器和签名**

- 都没有接：没有 `plugins.updater`，没有 `bundle.createUpdaterArtifacts`，没有 `bundle.windows.certificateThumbprint`。
- 不签名的后果（官方文档）：从浏览器下载的安装包会被 SmartScreen 拦一下；开着「智能应用控制」的 Windows 11 会直接拦截未签名的程序。小新机上自己构建的文件没有网络下载标记，不会触发 SmartScreen。
- 以后要签名，在 `bundle.windows` 里加 `certificateThumbprint`、`digestAlgorithm`（`sha256`）、`timestampUrl` 三项，打包器从这里读 **[已核实]**。

**文件关联**

- Windows 上只有 `ext`、`name`、`description` 三个字段起作用。现在 `description` 没配，NSIS 装完以后资源管理器「类型」一列会显示成 `XLSX File`、`CSV File` **[已核实]**；MSI 的模板会生成一个空的描述，WiX 接不接受要实测。按 1.3 把 `description` 配上就没有这个问题。
- NSIS 把 `name` 直接当注册表里的 ProgId 名，现在会生成 `Excel 工作簿`、`CSV 文件` 这样带空格和中文的键名 **[已核实]**。MSI 不用 `name`，自己生成 `SheetPi.xlsx`、`SheetPi.csv`。
- 默认打开方式的问题见 W3。

**CSP 和窗口**

- 不用改。`vite.config.ts` 用的是 `base: "./"` 相对路径，两个平台都适用。

### 1.3 建议修改点和建议值

| 优先级 | 配置点 | 现值 | 建议值 | 原因 |
|---|---|---|---|---|
| P0 | `bundle.targets` | `["dmg", "app"]` | Windows 侧：`["nsis", "msi"]` | 否则不出安装包。不想动仓库就先用 `--bundles` |
| P1 | `bundle.windows.nsis.languages` | 未设（只有英文） | `["SimpChinese", "English"]` | 默认只有 `English` **[已核实]**。`SimpChinese` 有现成翻译，按系统语言自动选 |
| P1 | `bundle.windows.nsis.installerIcon` / `uninstallerIcon` | 未设 | `"icons/icon.ico"` | 否则安装包是 NSIS 默认图标 |
| P1 | `bundle.fileAssociations[*].description` | 未设 | `"Excel 工作簿"`、`"CSV 文件"` | Windows 专有字段，资源管理器的「类型」列显示它 |
| P1 | `bundle.fileAssociations[*].name` | 中文 | Windows 侧改成 `SheetPi.xlsx`、`SheetPi.csv` | NSIS 拿它当 ProgId，应该用不含空格的 ASCII |
| P2 | `bundle.windows.wix.language` | 未设（`en-US`） | `"zh-CN"` | WiX 自带的向导文字会跟着变中文（**[待实测]**）；Tauri 自己的几句仍是英文，除非另给 `localePath`（见附录 C） |
| P2 | `bundle.windows.nsis.installMode` | 未设（`currentUser`） | 保持 `currentUser` | 不需要管理员，和数据目录同在用户目录下 |
| P2 | `bundle.windows.webviewInstallMode` | 未设（`downloadBootstrapper`） | 先保持默认 | 要发到不能联网的机器再换 `offlineInstaller`（安装包大 127 MB 左右） |
| P3 | `bundle.publisher` | 未设（得到 `hz`） | 显式写 `"hz"` 或真实名称 | 「应用和功能」里的发布者一栏 |
| P3 | `package.json` 的 `packageManager`、`engines` | 没有 | `"pnpm@11.24.0"`、`"node": ">=22.12"` | 把工具链版本钉住，避免小新机装到别的版本 |

**建议新增 `src-tauri/tauri.windows.conf.json`**（只在 Windows 构建时合并；这些结构都设了 `deny_unknown_fields`，字段名要一字不差）：

```json
{
  "bundle": {
    "targets": ["nsis", "msi"],
    "windows": {
      "webviewInstallMode": { "type": "downloadBootstrapper", "silent": true },
      "allowDowngrades": true,
      "nsis": {
        "installMode": "currentUser",
        "languages": ["SimpChinese", "English"],
        "installerIcon": "icons/icon.ico",
        "uninstallerIcon": "icons/icon.ico"
      },
      "wix": { "language": "zh-CN" }
    },
    "fileAssociations": [
      {
        "ext": ["xlsx"],
        "name": "SheetPi.xlsx",
        "description": "Excel 工作簿",
        "role": "Editor",
        "mimeType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      },
      {
        "ext": ["csv"],
        "name": "SheetPi.csv",
        "description": "CSV 文件",
        "role": "Editor",
        "mimeType": "text/csv"
      }
    ]
  }
}
```

说明：

- 平台配置里的数组是整体替换，不是追加 **[已核实]**。所以 `targets`、`fileAssociations` 写什么就是什么。
- 如果决定 Windows 上不注册文件关联（W3 的选项 b），把 `fileAssociations` 写成 `[]`。
- 第一次出包之前**不需要**这个文件：用 `--bundles` 就行。它和 W1、W2 的代码修复放在同一个提交里，然后重新出一次包。
- 第一轮只想出 NSIS 的话，`targets` 写 `["nsis"]`。

## 2. Windows 构建机依赖清单

| 依赖 | 版本要求 | 用在哪 | 装法 | 验证 |
|---|---|---|---|---|
| Git for Windows | 任意近期版本 | 从 bundle 克隆 | `winget install Git.Git` | `git --version` |
| Node.js | 22.12 以上（或 20.19 以上），建议 26.x LTS | Vite 8.3.8、rolldown 1.2.19、`@vitejs/plugin-react` 6.3.0 的 `engines` 都是 `^20.19.0` 或 `>=22.12.0`；Mac 构建机是 v26.0.0 | `winget install OpenJS.NodeJS.LTS` | `node -v` |
| pnpm | 11.x（Mac 是 11.24.0） | lockfile 是 v9；`pnpm-workspace.yaml` 用了 `allowBuilds` | `npm install -g pnpm@11` | `pnpm -v` |
| Rust（MSVC 工具链） | stable，1.90 以上（Mac 是 1.100.0）；工具链 `stable-x86_64-pc-windows-msvc` | Tauri 这一系的最低版本是 1.90；项目用 edition 2024。rustup 在 x64 Windows 上默认装的就是这个工具链，不用再 `rustup target add` | `winget install Rustlang.Rustup` | `rustup show active-toolchain` |
| Microsoft C++ Build Tools | VS 2022，「使用 C++ 的桌面开发」 | `cl.exe`（见下）、`link.exe`、`rc.exe` | 见下方命令 | `vswhere.exe` |
| Windows SDK（上一项自带） | 10.0.19041 以上 | `rc.exe`：把图标和清单嵌进可执行文件 | 同上 | 找得到 `rc.exe` |
| WebView2 运行时 | Windows 11 自带 | 运行应用 | 不用装 | 注册表里的 `pv` 值 |
| VBSCRIPT 可选功能 | 只在打 MSI 时需要 | WiX 的 `light.exe` | 设置 → 系统 → 可选功能 | 打 MSI 不报 `failed to run light.exe` |
| Tauri CLI | 2.12.4，随 `pnpm install` 装 | `pnpm tauri …` | 不用单独装 | `pnpm tauri --version` |
| NSIS、WiX 工具 | NSIS 3.13（2.4 MB，另加 34 KB 插件）；WiX 3.14（41 MB） | 打包器第一次打包时自动下载，都来自 GitHub，缓存在 `%LOCALAPPDATA%\tauri\` **[已核实]** | 自动；网络不通见 7.2 | 打包不报下载失败 |

需要 C 编译器的依赖只有三个 **[已核实，`cargo tree --target x86_64-pc-windows-msvc`]**：

- `libduckdb-sys` 1.20000.2：源码随 crate 发布，要编 305 个 C++ 文件。没有单个的超大文件，`cc` 会并行编，耗时主要看核数。
- `zstd-sys`、`ring`：C 和汇编，量很小。
- 不需要 OpenSSL、不需要 NASM、不需要 CMake。Windows 目标的依赖图一共 336 个 crate，`Cargo.lock` 里都有。

不要用 pnpm 12：它的构建脚本审批比 11 严，官方文档写明没裁决过的构建脚本会直接报 `ERR_PNPM_IGNORED_BUILDS`，这个仓库的 `allowBuilds` 只列了 `protobufjs` 和 `esbuild`。

硬件建议：内存 16 GB（LTO 链接阶段吃内存），磁盘剩余 30 GB 以上。

**安装命令**（PowerShell；`winget` 的包名以 `winget search` 的结果为准，搜不到就用官网安装包）：

```powershell
# 1) Git for Windows
winget install --id Git.Git -e --source winget --accept-package-agreements --accept-source-agreements

# 2) Node.js LTS
winget install --id OpenJS.NodeJS.LTS -e --source winget

# 3) 装完 Node 后重开一个终端，再装 pnpm
npm install -g pnpm@11

# 4) Microsoft C++ Build Tools（MSVC v143 + Windows 11 SDK；下载几个 GB，15–40 分钟）
winget install --id Microsoft.VisualStudio.2022.BuildTools -e --source winget --override "--quiet --wait --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"

# 5) Rust（默认装 stable-x86_64-pc-windows-msvc）
winget install --id Rustlang.Rustup -e --source winget
```

Rust 下载慢的话换 rsproxy 镜像（仓库的 `src-tauri/.cargo/config.toml` 已经在用 rsproxy 拉 crate，两边配套）：

```powershell
$env:RUSTUP_DIST_SERVER = "https://rsproxy.cn"
$env:RUSTUP_UPDATE_ROOT = "https://rsproxy.cn/rustup"
[Environment]::SetEnvironmentVariable("RUSTUP_DIST_SERVER", "https://rsproxy.cn", "User")
[Environment]::SetEnvironmentVariable("RUSTUP_UPDATE_ROOT", "https://rsproxy.cn/rustup", "User")
Invoke-WebRequest "https://rsproxy.cn/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe" -OutFile "$env:TEMP\rustup-init.exe"
& "$env:TEMP\rustup-init.exe" -y --default-host x86_64-pc-windows-msvc --profile minimal
```

装完以后重开终端，逐项验证：

```powershell
git --version; node -v; pnpm -v; rustc -V; cargo -V; rustup show active-toolchain
& "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin" -Directory | ForEach-Object { "$($_.Name)  rc.exe=" + (Test-Path "$($_.FullName)\x64\rc.exe") }
"WebView2: " + (Get-ItemProperty "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" -ErrorAction SilentlyContinue).pv
```

两项可选的系统设置（都要管理员 PowerShell）：

```powershell
# 长路径：仓库如果没放在很短的路径下，打开它更保险
New-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem" -Name LongPathsEnabled -PropertyType DWORD -Value 1 -Force

# 让 Defender 构建期间不扫仓库目录（编译快不少；构建完可以 Remove-MpPreference -ExclusionPath "C:\sheetpi-build\sheetpi"）
Add-MpPreference -ExclusionPath "C:\sheetpi-build\sheetpi"
```

## 3. 从 bundle 到出包的完整命令序列

都在 PowerShell 里执行，从小新机的用户目录开始，3.1 和 3.2 要在同一个窗口里（3.1 定义了 `$Bundle`）。命令里的版本号按 0.1.6 写。

### 3.1 预检

```powershell
$Bundle = "$env:USERPROFILE\sheetpi-build\sheetpi-win.bundle"
"系统      : " + (Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion").DisplayVersion + "  build " + [System.Environment]::OSVersion.Version.Build
"逻辑核    : " + (Get-CimInstance Win32_Processor).NumberOfLogicalProcessors
"内存 GB   : " + [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory/1GB,1)
"C 盘剩余GB: " + [math]::Round((Get-PSDrive C).Free/1GB,1)
"用户名    : $env:USERNAME"
"bundle    : 存在=" + (Test-Path $Bundle) + $(if (Test-Path $Bundle) { "  {0:N1} MB" -f ((Get-Item $Bundle).Length/1MB) } else { "" })
```

预期：Windows 11（build 22000 以上）；内存 16 GB 左右；C 盘剩余 30 GB 以上；bundle 约 28 MB。用户名含中文的话，更要把仓库放到 `C:\sheetpi-build`（原因见第 4 节「长路径和非 ASCII 路径」）。

### 3.2 克隆

```powershell
New-Item -ItemType Directory -Force C:\sheetpi-build | Out-Null
cd C:\sheetpi-build
git bundle verify $Bundle        # 预期最后一行 "…bundle is okay"
git bundle list-heads $Bundle    # 看里面有哪些分支、HEAD 指向谁
git clone -c core.autocrlf=false -c core.longpaths=true $Bundle sheetpi
cd sheetpi
git log --oneline -1             # 预期 3b51190 WIP: Windows 移植前的进行中改动…
git status --short               # 预期没有任何输出
git config --get core.autocrlf   # 预期 false
```

- 仓库里 449 个文本文件全是 LF，没有 `.gitattributes`。Git for Windows 默认会在检出时转成 CRLF，所以这里显式关掉：免得多行模板字符串里混进 `\r`，也免得以后从 Windows 提交时整文件变 diff。
- `git log` 如果不是 `3b51190`，说明 bundle 是更早打的，先别往下走，核对一下版本。
- 克隆出来的 `origin` 指向 bundle 文件本身。以后同步新提交：Mac 上 `git bundle create sheetpi-win-2.bundle 3b51190..main`，传过来以后 `git pull <新 bundle 的路径> main`。

预期产物：`C:\sheetpi-build\sheetpi\`，约 600 个文件。耗时：一分钟以内。

### 3.3 安装依赖并自检前端

```powershell
cd C:\sheetpi-build\sheetpi
pnpm install --frozen-lockfile
pnpm build
pnpm tauri --version
```

- 预期产物：`node_modules\`；`dist\index.html` 和 `dist\assets\`。
- `pnpm install` 会提示「The "pnpm" field in package.json is no longer read by pnpm」，Mac 上也有同样的一条，可以忽略。
- 如果报 `ERR_PNPM_OUTDATED_LOCKFILE`，先确认 pnpm 是不是 11.x；是的话再跑一次不带 `--frozen-lockfile` 的 `pnpm install`，看 `git diff pnpm-lock.yaml` 改了什么。
- 耗时：`pnpm install` 1–5 分钟（看网速）；`pnpm build` 1 分钟左右。`Cargo.lock` 和 `Cargo.toml` 是一致的 **[已核实，`cargo metadata --locked`]**。

### 3.4 打包

```powershell
cd C:\sheetpi-build\sheetpi
pnpm tauri build --bundles "nsis"
```

- 值要加引号：PowerShell 会把不带引号的 `nsis,msi` 拆成两个参数。一次打两种就写 `--bundles "nsis,msi"`。
- 这一步依次做：`pnpm build` → `cargo build --release`（在 `src-tauri` 里跑，所以 `.cargo/config.toml` 的 rsproxy 镜像生效）→ 下载 NSIS → 压成安装包。
- 预期产物见第 5 节。
- 耗时：首次 20–45 分钟，大头是 336 个 crate 的首次编译、DuckDB 的 305 个 C++ 文件、最后的 LTO 链接。之后只改前端的话 4–10 分钟（前端资源是编进主程序的，主程序要重新编译链接）。
- 要和 Mac 上一样把正式包放到单独目录：先 `$env:CARGO_TARGET_DIR = "C:\sheetpi-build\sheetpi\src-tauri\target-release"`。产物路径里的 `target` 换成 `target-release`，其余一样。

MSI（可选，NSIS 跑通以后）：

```powershell
pnpm tauri build --bundles "msi"
```

多一次 WiX 的 GitHub 下载，需要 VBSCRIPT 可选功能。耗时在已有编译产物的基础上 3–8 分钟。

### 3.5 核对产物并归档

```powershell
cd C:\sheetpi-build\sheetpi
Get-ChildItem src-tauri\target\release\sheetpi.exe, src-tauri\target\release\bundle\nsis\*.exe |
  Select-Object Name, @{n='MB';e={[math]::Round($_.Length/1MB,1)}}, LastWriteTime
(Get-Item src-tauri\target\release\sheetpi.exe).VersionInfo | Format-List ProductName, FileVersion, FileDescription

New-Item -ItemType Directory -Force dist-desktop | Out-Null
Copy-Item src-tauri\target\release\bundle\nsis\SheetPi_0.1.6_x64-setup.exe dist-desktop\SheetPi-v0.1.6-windows-x64-setup.exe
Get-FileHash dist-desktop\SheetPi-v0.1.6-windows-x64-setup.exe -Algorithm SHA256 | Format-List

# 把这一行记下来：哪个提交、什么工具链出的这个包
"commit " + (git rev-parse --short HEAD) + "  rustc " + (rustc --version) + "  node " + (node -v) + "  pnpm " + (pnpm -v)
```

对外文件名沿用 README 的约定 `SheetPi-v<版本号>-<平台>-<架构>`。

顺手查一下主程序依赖哪些运行库（W12）。「x64 Native Tools 命令提示符」是装 Build Tools 时自带的：

```bat
:: 在「x64 Native Tools Command Prompt for VS 2022」里
cd /d C:\sheetpi-build\sheetpi
dumpbin /dependents src-tauri\target\release\sheetpi.exe | findstr /i "VCRUNTIME MSVCP UCRTBASE api-ms-win-crt"
```

- 只出现 `ucrtbase.dll` 或 `api-ms-win-crt-*.dll`：没有问题，它们是 Windows 自带的。
- 出现 `VCRUNTIME140.dll`、`VCRUNTIME140_1.dll`、`MSVCP140.dll`：目标机器要装 VC++ Redistributable。想让它彻底静态链接，见 7.1 的对应一行。

### 3.6 安装、启动、卸载

```powershell
# 交互安装
Start-Process .\src-tauri\target\release\bundle\nsis\SheetPi_0.1.6_x64-setup.exe

# 静默安装 / 静默卸载（自动化用）
Start-Process .\src-tauri\target\release\bundle\nsis\SheetPi_0.1.6_x64-setup.exe -ArgumentList "/S" -Wait
Start-Process "$env:LOCALAPPDATA\SheetPi\uninstall.exe" -ArgumentList "/S" -Wait

# 启动 / 结束
Start-Process "$env:LOCALAPPDATA\SheetPi\sheetpi.exe"
Stop-Process -Name sheetpi

# 安装记录、数据目录、崩溃日志
Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\SheetPi" | Select-Object DisplayName, DisplayVersion, Publisher, InstallLocation
explorer "$env:LOCALAPPDATA\com.hz.sheetpi\EBWebView"
Get-WinEvent -FilterHashtable @{LogName='Application'; ProviderName='Application Error'} -MaxEvents 20 | Where-Object Message -match "sheetpi"
```

NSIS 安装器的开关 **[已核实]**：`/S` 静默，`/P` 只显示进度，`/NS` 不建快捷方式，`/D=路径` 指定安装目录（必须放最后）。静默和只显示进度的安装会默认建桌面快捷方式。

### 3.7 耗时汇总

| 步骤 | 估计耗时 |
|---|---|
| 装 Build Tools | 15–40 分钟 |
| 装 Git、Node、pnpm、Rust | 5–10 分钟 |
| 从 bundle 克隆 | 1 分钟以内 |
| `pnpm install` | 1–5 分钟 |
| `pnpm build` | 1 分钟左右 |
| 首次 `pnpm tauri build --bundles "nsis"` | 20–45 分钟 |
| 之后只改前端再打包 | 4–10 分钟 |
| 之后改了 Rust 再打包 | 5–12 分钟 |
| 追加打 MSI | 3–8 分钟 |

## 4. macOS 到 Windows 的坑清单，以及本仓库的命中情况

级别：**必修**（不修就不能正常用）、**发布前修**（自己用没事，发给别人之前要修）、**出包前处理**（不处理就没有安装包，但有命令行参数可以绕过）、**建议**、**留意**。

| 编号 | 坑 | 本仓库的情况 | 级别 |
|---|---|---|---|
| W1 | 路径分隔符 | **命中**。4 处用 `split("/")` 取文件名，Windows 的路径是 `\`：`src/files.ts:347`（打开）、`src/files.ts:575`（另存为）、`src/files.ts:642`（导出 CSV）、`src/App.tsx:2566`（打开失败的提示）。`src/NativeDataModal.tsx:77` 用的是 `split(/[\\/]/)`，是对的 | 必修 |
| W2 | 平台条件代码 | **命中**。`src-tauri/src/lib.rs:157-158` 在 Windows 上用 `cmd /C start "" <url>` 打开外链 | 发布前修 |
| W3 | 文件关联的语义 | **命中**。见下文 W3 | 发布前决策 |
| W4 | 打包目标 | **命中**。`bundle.targets` 里没有 `nsis`、`msi`，不加 `--bundles` 就不出安装包，见第 1 节 | 出包前处理 |
| W5 | 测试专用的原生依赖 | **命中**。`test-hooks` 这个 feature 依赖 `objc2`（`src-tauri/Cargo.toml:12`、`:31`），`objc2` 在非 Apple 平台直接 `compile_error!`；`src-tauri/src/test_hooks.rs:67` 还调了一个只在 macOS 下存在的函数（定义在 `:94`） | 建议 |
| W6 | WebView2 自带的浏览器快捷键 | **未处理**。Tauri 2.12.5 没有暴露这个开关，wry 默认开着 **[已核实]** | 建议 |
| W7 | 文件被占用时的改名覆盖 | **可能命中**。保存是「写 `<文件名>.sheetpi.tmp` 再改名覆盖」（`src/files.ts:533-536`、`src-tauri/src/sparse.rs:890-915`）。Windows 上目标文件被别的程序开着时改名会失败，没有重试 | 留意 |
| W8 | 快捷键提示文案 | **命中**。界面里写死了 `⌘`：`src/help.ts:60`、`:70`、`:80`、`:423`、`:540`，`src/ui/HelpVisual.tsx:68`，`src/modals/SettingsModal.tsx:206-211`，`src/aiManual.ts:89`，两个语言包各 26 处。快捷键本身没问题，代码里都是 `e.metaKey \|\| e.ctrlKey` | 建议 |
| W9 | 等宽字体 | **命中**。`src/App.css` 里 21 处等宽字体栈，都是 `ui-monospace` 打头、`Menlo` 收尾，中间没有 Windows 上的字体，SQL 编辑框、AI 工具参数、代码块会落到系统默认等宽字体 | 建议 |
| W10 | 稀疏模式的残留清理 | **已知差异**。`src-tauri/src/sparse.rs:378-390` 在 Windows 上查不了进程是否还在，退回「超过一天才算残留」 | 留意 |
| W11 | 路径的大小写和 `\\?\` 前缀 | **可能命中**。同一个文件按路径字符串判等（`src/App.tsx:1457`、`:1462`、`:1643`），Rust 侧的缓存也按路径字符串做键 | 留意 |
| W12 | VC++ 运行库 | **未核实，可能到第一次链接才见分晓**。Tauri 默认让 Rust 部分静态链接 VC 运行库 **[已核实]**；DuckDB 的 C++ 是 `cc` 用 `/MD` 编的 **[已核实]**。两者的链接参数不一定合得上：轻则主程序仍然依赖 `MSVCP140.dll`，重则链接时报 `__imp_` 开头的符号找不到 | 留意，遇到时按 7.1 处理 |
| W13 | 隐藏目录的白名单 | **行为不同，不是 bug**。macOS 上放在点开头目录里的文件读不了（README 有记）；Windows 上 Tauri 的文件白名单默认不拦点开头的名字 **[已核实]**，能读 | 留意 |
| W14 | 图标格式 | **不用改**。Windows 只认 `.ico`，`icons/icon.ico` 齐全，六个尺寸都在 **[已核实]**；只是 NSIS 的安装器图标要单独配（1.3） | 建议 |
| W15 | 默认安装路径 | **不用改**。NSIS 默认装给当前用户，在 `%LOCALAPPDATA%\SheetPi\`；MSI 在 `C:\Program Files\SheetPi\`。数据目录跟 identifier 走，见第 5 节 **[已核实]** | — |
| W16 | 不走保存对话框的浏览器式下载 | **可能命中**。导出使用日志（`src/logger.ts:187-192`）、导出技能（`src/SkillCenter.tsx:25-31`）、页面导出 HTML 和 PNG（`src/PageOverlay.tsx:250-269`）用的是 `<a download>`，不弹保存对话框 | 留意 |
| — | 长路径、非 ASCII 路径、防病毒 | 仓库整体的事，见下面两小节 | 留意 |

下面逐条展开有内容的几项，最后是「本仓库已经处理好的」清单。

### W1 路径分隔符（必修）

对话框和拖放给出的路径在 Windows 上形如 `C:\Users\小新\Desktop\预算.xlsx`。`split("/").pop()` 切不动，返回整条路径，于是：

- 标签页标题（`src/App.tsx:3790`）显示整条路径。
- 「最近打开」的名称和键都是整条路径。
- 打开 CSV 时表名取自文件名（`src/files.ts:1052` 的 `safeSheetName(name)`），会被清洗成 `C__Users_小新_Desktop_预算` 这种，再截到 31 个字符。
- 另存为对话框的默认文件名是 `doc.name`（`src/App.tsx:1757`、`:2669`），也会带着整条路径。

建议的最小改动：把 4 处都换成 `path.split(/[\\/]/).pop() || path`，和 `src/NativeDataModal.tsx:77` 保持一致。

### W2 外链在 Windows 上走 `cmd /C start`（发布前修）

`src/externalLink.ts:33` 会把界面上**所有** `http(s)` 链接交给原生命令，包括 AI 回复和联网搜索结果里的链接。Windows 分支（`src-tauri/src/lib.rs:157-158`）把 URL 作为参数交给 `cmd.exe`。Rust 的参数转义是给 `CreateProcess` 用的，不处理 `cmd` 的元字符：

- `https://site.com/?a=1&b=2` 只会打开到 `&` 之前，`b=2` 被 `cmd` 当成另一条命令执行。查询串里带 `&` 的链接非常常见。
- 链接内容来自模型输出和网页，等于给了一条命令注入的路。命令本身已经校验了只放行 http 和 https，但那不够。
- 另外每次打开链接都会闪一下控制台窗口。

建议：换成官方的 `tauri-plugin-opener`（Rust 侧调 `open_url`）。想少加依赖的话，把那一行换成 `Command::new("rundll32").args(["url.dll,FileProtocolHandler", url.as_str()])`，不经过 `cmd.exe`。这两种写法都还没有编译验证过。

### W3 文件关联的语义（发布前决策）

macOS 上 `rank: Alternate` 的意思是「只出现在打开方式里，不当默认」。Windows 没有对应的机制 **[已核实，两种安装器的模板]**：

- NSIS 装给当前用户时把 `HKCU\Software\Classes\.xlsx` 的默认值直接改成 SheetPi 的 ProgId（装给所有用户时是 HKLM），原值存进 `<ProgId>_backup`，卸载时恢复。
- MSI 做的是同样的事，写在机器级。
- 如果系统里已经有用户选定的默认程序（`FileExts\.xlsx\UserChoice`），它优先，安装 SheetPi 没有影响。如果没有，装完以后双击 `.xlsx` 就是用 SheetPi 打开。

三个选项：

- a. 接受。对一个表格软件来说当默认打开方式说得过去。在 `tauri.windows.conf.json` 里按 1.3 的写法把 ProgId 换成 ASCII、补上 `description`。
- b. Windows 上不注册文件关联，`fileAssociations` 写成 `[]`。代价是没有「双击打开」。
- c. 自己写 NSIS 模板或钩子，只登记到「打开方式」列表，不动默认值。工作量最大，以后再说。

另外，设置里的「设为 xlsx / csv 默认打开方式（桌面版）」这个勾选框（`src/modals/SettingsModal.tsx:182`）现在只是存一个偏好，不会去改系统设置。Windows 上文件关联是安装器说了算，这个勾选框和实际行为对不上，要么实现它，要么先隐藏。

不管选哪个，安装之前先把现状记下来，方便对照和恢复：

```powershell
cmd /c "assoc .xlsx"
cmd /c "assoc .csv"
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.xlsx\UserChoice" 2>$null
reg query "HKCU\Software\Classes\.xlsx" /ve 2>$null
```

### W5 `test-hooks` 在 Windows 上编不过（建议）

正式包不开这个 feature，不受影响。受影响的是桌面测试包（`VITE_SHEETPI_TEST_HOOKS=1 pnpm tauri build --features test-hooks`）和 `audit-tools/probes/desktop_probe.py` 这套桌面自动化探针：在 Windows 上带 `--features test-hooks` 会在 `objc2` 的 `compile_error!` 处失败。

想在 Windows 上跑桌面探针要做三处改动：把 `objc2` 改成 `[target.'cfg(target_os = "macos")'.dependencies]` 下的可选依赖；`test_hooks.rs:67` 的调用加上 `#[cfg(target_os = "macos")]`；探针脚本里的 `open -g`、`CFFIXED_USER_HOME` 这些 macOS 启动方式要换成 Windows 的。首轮不建议做，用第 6 节的人工清单。

### W6 WebView2 自带的浏览器快捷键（建议）

wry 默认保留 WebView2 的浏览器快捷键，Tauri 2.12.5 没有把它做成配置项 **[已核实]**。应用自己处理了 Ctrl+S、O、N、F、J 并调了 `preventDefault`，这些不受影响。没有处理的有打印（Ctrl+P）、刷新（F5、Ctrl+R）、查找栏（Ctrl+G、F3）、脱字浏览（F7）等，具体哪些会触发要实测。刷新会重走会话恢复，有未保存修改时会先弹浏览器的离开确认。

要关掉只能在 Rust 里对 Windows 做平台调用：在 `setup` 里对主窗口调 `with_webview(...)`，从回调里拿到 WebView2 的控制器，把 `AreBrowserAcceleratorKeysEnabled` 设成 `false`。要给 `webview2-com` 加一个只在 Windows 生效的依赖。不急，实测确认有干扰再做。

### W7 文件被占用时的改名覆盖（留意）

macOS 上改名覆盖一个正被别的程序打开的文件没问题。Windows 上如果目标文件正被 Excel、WPS 或者杀毒软件占着，改名会失败。失败时前端会提示保存失败，原文件和临时文件的清理逻辑都在（`src/files.ts:537-539`），不会损坏文件。实测时重点看两种情况：文件正在 Excel 里开着时保存；机器上装了第三方杀毒软件时连续保存。如果出现偶发失败，给改名加两三次短间隔重试。

### W16 浏览器式下载在桌面壳里的表现（留意）

有四处导出走的是网页的路子：生成一个 blob，用 `<a download>` 触发浏览器下载。它们不经过 6.4 那些保存对话框。Windows 上 WebView2 对这种下载有自己的处理（右上角的下载提示，文件进「下载」文件夹）**[待实测]**；macOS 的 WKWebView 里是什么表现，README 也写着没验证过。两边的表现多半不一样，实测时记下文件落在哪里。

### 长路径和非 ASCII 路径（仓库整体）

- 仓库放到 `C:\sheetpi-build\sheetpi` 这样的短路径，不要放到桌面、文档这类可能被 OneDrive 同步的目录。
- libduckdb-sys 会把 DuckDB 源码解到 `<target>\duckdb-sources\<16 位哈希>\` 下，最长的源文件相对路径是 74 个字符 **[已核实]**。按推荐的短路径算，离 260 的上限还有一百多个字符；仓库路径超过 120 个字符才开始有风险。
- 用户名含中文的话，`%LOCALAPPDATA%` 下的 NSIS、WiX 工具目录也会含中文。真遇到 `makensis` 或 `light.exe` 出问题，在配置里加 `"useLocalToolsDir": true`，把工具缓存挪到仓库的 `target\.tauri\` 下。

### 防病毒和系统防护（仓库整体）

- 没有签名。发出去的安装包从浏览器下载后会被 SmartScreen 拦；开着「智能应用控制」的机器会直接拦。
- 未签名的 Rust 程序加 NSIS 安装器，偶尔会被杀毒软件按启发式规则误报。误报了就到微软的安全情报页面提交误报；长期的办法是买代码签名证书。
- 「受控文件夹访问」如果开着，会拦住程序往桌面、文档里写文件。保存失败又找不到原因时先看这里。

### 本仓库已经处理好的

- `src-tauri/src/main.rs:2` 有 `windows_subsystem = "windows"`，正式包不会带控制台窗口。
- 冷启动的文件关联参数（`src-tauri/src/lib.rs:269-272`）和第二实例转交的参数（`:241-245`）都按启动参数处理，Windows 走的就是这两条路；macOS 专用的 `RunEvent::Opened` 用 `cfg` 隔开（`:309-310`）。
- 稀疏模式只把工作表 XML 解到临时目录，不长期占着原文件（`src-tauri/src/sparse.rs:324-347`）；替换前先关句柄的注释也已经是按 Windows 写的（`:810`）。
- 文件白名单的通配符在 Windows 上能匹配反斜杠路径 **[已核实，`glob` 0.3.4 和 `tauri` 2.12.5 的源码]**。
- 原生依赖：需要 C 编译器的只有 `libduckdb-sys`、`zstd-sys`、`ring` 三个，装好 Build Tools 就行；`objc2` 只在 `test-hooks` 下才参与编译（W5）。
- 拖放用的是 Tauri 的拖放事件（`src/desktopDrop.ts`），不依赖网页的 drop 事件，两个平台一致。
- 快捷键判断都是 `metaKey || ctrlKey`。
- 复制粘贴有基于剪贴板事件的兜底（`src/App.tsx:2146-2203`），不依赖 WebView2 的剪贴板读取权限。
- API Key 存在 IndexedDB，不碰系统钥匙串（`src/keystore.ts`），WebView2 上做法相同。
- 可执行文件的属性信息不用另外配：「文件说明」「公司」分别取自 `productName` 和 `bundle.publisher` **[已核实]**。
- Rust 单元测试在 Windows 上应当能过，但有两点：依赖的样例 `public/test-assets/big.xlsx` 不在仓库里，要先 `pnpm tsx scripts/make-big-xlsx.ts` 生成；`src-tauri/src/lib.rs:475-518` 的白名单测试只用了 POSIX 风格的路径，建议补两行 `C:\Users\…\预算 表.xlsx` 这样的用例。

## 5. 构建产物路径

默认 target 目录（没有设 `CARGO_TARGET_DIR`）：

| 产物 | 路径（相对仓库根目录） | 说明 |
|---|---|---|
| 主程序 | `src-tauri\target\release\sheetpi.exe` | 不装也能直接双击运行，适合先做冒烟 |
| NSIS 安装包 | `src-tauri\target\release\bundle\nsis\SheetPi_0.1.6_x64-setup.exe` | 第一轮的交付物 |
| MSI 安装包 | `src-tauri\target\release\bundle\msi\SheetPi_0.1.6_x64_en-US.msi` | 配了 `wix.language: "zh-CN"` 时后缀是 `_zh-CN.msi` |
| NSIS 生成的脚本 | `src-tauri\target\release\nsis\x64\installer.nsi` | 排查安装器问题用 |
| WiX 的中间文件 | `src-tauri\target\release\wix\x64\` | 同上 |
| 前端 | `dist\` | `pnpm build` 的产物，会被编进主程序 |
| 对外归档 | `dist-desktop\SheetPi-v0.1.6-windows-x64-setup.exe` | 按约定改名后的副本 |

- 文件名规则 **[已核实]**：NSIS 是 `<产品名>_<版本>_<架构>-setup.exe`，MSI 是 `<产品名>_<版本>_<架构>_<语言>.msi`。
- 设了 `CARGO_TARGET_DIR`（比如 README 约定的 `src-tauri\target-release`）时，上面的 `src-tauri\target\` 都换成 `src-tauri\target-release\`。
- 加了 `--target x86_64-pc-windows-msvc` 时会多一层 `target\x86_64-pc-windows-msvc\release\`。这台机器是 x64，不需要加。

安装以后的位置：

| 东西 | 位置 |
|---|---|
| 程序（NSIS，默认装给当前用户） | `C:\Users\<用户名>\AppData\Local\SheetPi\`（`sheetpi.exe`、`uninstall.exe`） |
| 程序（MSI，或 NSIS 改成 `perMachine`） | `C:\Program Files\SheetPi\` |
| 应用数据 | `C:\Users\<用户名>\AppData\Local\com.hz.sheetpi\EBWebView\` |
| 卸载记录 | `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\SheetPi` |
| 稀疏模式的解压目录 | `%LOCALAPPDATA%\Temp\sheetpi-sparse\`（构建机上的打包工具缓存在 `%LOCALAPPDATA%\tauri\`） |

## 6. 端到端安装测试清单

前提：用 3.4 打出来的安装包装好，先关掉 `pnpm tauri dev` 之类正在跑的开发实例。标 **W1** 的条目在修复之前预期不通过。标 **[待实测]** 的是只有到 Windows 上才知道结果的。

### 6.1 安装、卸载、升级

| 编号 | 操作 | 预期 | Windows 关注点 |
|---|---|---|---|
| A1 | 双击 `SheetPi_0.1.6_x64-setup.exe` | 出安装向导，中文系统上是中文；没有 UAC 弹窗 | 本机构建的文件不应触发 SmartScreen |
| A2 | 一路下一步装完 | `%LOCALAPPDATA%\SheetPi\` 里有 `sheetpi.exe`、`uninstall.exe`；开始菜单里有 SheetPi；桌面上有快捷方式 | |
| A3 | 设置 → 应用 → 已安装的应用，搜 SheetPi | 名称 SheetPi、版本 0.1.6、发布者 `hz` | 配了 `publisher` 就不是 `hz` |
| A4 | 看快捷方式和安装包文件的图标 | 绿圆角方块加白色 π | 不配 `installerIcon` 时，安装包和卸载器是 NSIS 默认图标 |
| A5 | `sheetpi.exe` 的文件属性 → 详细信息 | 产品名称 SheetPi、文件说明 SheetPi、文件版本 0.1.6、公司 `hz` | 数字版本号是 0.1.6.0 |
| A6 | 不关应用，再运行一次安装包 | 提示先关闭应用，不强杀 | |
| A7 | 再运行一次安装包覆盖安装 | 原地更新，不会出现两份；用户数据还在 | |
| A8 | 卸载，不勾「删除应用数据」 | 程序目录和快捷方式没了；`%LOCALAPPDATA%\com.hz.sheetpi` 还在，重装后 Key 和对话都回来 | |
| A9 | 卸载时勾「删除应用数据」 | `%LOCALAPPDATA%\com.hz.sheetpi` 被清掉，API Key 没了 | 会清掉 Key，提示用户之前先知道 |
| A10 | `…-setup.exe /S` 和 `uninstall.exe /S` | 无界面完成 | 自动化安装用 |
| A11 | 安装前按 W3 记下 `.xlsx`、`.csv` 的默认程序，安装后再看一遍 | 和选的方案一致 | 关键决策点 |
| A12 | 装了 MSI 的话：安装、卸载各一遍 | 要 UAC；装在 `C:\Program Files\SheetPi\`；能从「已安装的应用」里卸载 | 和 NSIS 的卸载记录会不会互相覆盖 **[待实测]** |
| A13 | 设置 → 通用里看「设为 xlsx / csv 默认打开方式」这个勾选框 | **[待实测]** 勾选、取消都不改系统设置（现在只是存偏好） | 和 W3 的实际行为对不上，产品上要定 |

### 6.2 启动、窗口、会话

| 编号 | 操作 | 预期 | Windows 关注点 |
|---|---|---|---|
| C1 | 从开始菜单启动 | 窗口出现并加载完界面；放得下就居中，放不下就最大化 | 记一下从点击到可用的秒数，和 Mac 上的体感对比 |
| C2 | 显示缩放调到 125%、150% 各看一次 | 文字和线条清晰，界面不溢出 | |
| C3 | 应用开着再点一次快捷方式 | 不会出现第二个窗口 | 单实例 |
| C4 | 看任务栏图标和窗口标题 | 绿 π 图标；标题是「简表 SheetPi」 | |
| C5 | 开两个文件，保存，退出，再启动 | 两个标签都恢复，当前标签也对 | |
| C6 | 任务管理器里看进程 | 一个 `sheetpi.exe` 加几个 WebView2 子进程，内存占用记一下 | |
| C7 | 有未保存修改时从开始菜单关机 | **[待实测]** 关机前是否被拦下；没拦下的话，开机后能不能从会话恢复或崩溃备份里找回来 | 低优先级 |

### 6.3 新建、单元格编辑、公式计算

| 编号 | 操作 | 预期 | Windows 关注点 |
|---|---|---|---|
| D1 | Ctrl+N 新建 | 多一个空白工作簿标签 | |
| D2 | 输入文本、数字、日期、百分比、货币；Tab、Enter、方向键移动 | 值和格式都对 | |
| D3 | 用微软拼音在单元格里输中文 | 候选框跟着光标；空格上屏、Esc 取消、回车都不串行 | IME 是 WebView2 上最常见的问题点 **[待实测]** |
| D4 | 公式：`=SUM(A1:A5)`、`=AVERAGE(…)`、`=IF(…)`、跨表引用、`$A$1` | 计算结果和 Excel 一致 | |
| D5 | 填充：Ctrl+Enter、Ctrl+D、拖填充柄、双击填充柄 | 公式的相对引用跟着平移 | |
| D6 | 撤销和重做：Ctrl+Z、Ctrl+Shift+Z | 同一个撤销栈 | Windows 用户习惯 Ctrl+Y，看它是否也能重做 **[待实测]** |
| D7 | 排序、筛选、查找替换（Ctrl+F）、格式栏（粗体、颜色、边框、数字格式、合并、换行）、行高列宽、冻结 | 各自生效 | |
| D8 | 工作表管理：重命名、复制、隐藏、上下移 | 生效 | |
| D9 | 选中一列数字看底栏求和；点 Σ 写公式 | 求和正确，带千分位 | |
| D10 | 建柱状图、折线图、饼图；滚动和缩放页面 | 图表跟着走，位置正确 | Canvas 在 WebView2 上的表现 **[待实测]** |
| D11 | 切主题（浅色、深色、四季）和语言（中文、English） | 整个界面跟着变 | 看窗口标题栏和深色主题搭不搭 |
| D12 | 在表内复制、剪切、粘贴；和 Excel、WPS 互拷（中文、公式、多格区域） | 内容和格式符合预期 | |
| D13 | 按 Ctrl+P、F5、Ctrl+R、Ctrl+G、F7 | **[待实测]** 记下哪些触发了 WebView2 自带的行为 | W6 |
| D14 | 看整体字体：正文、公式栏、SQL 编辑框、AI 侧栏的代码块 | 中文清晰，没有宋体点阵感 | W9 |

### 6.4 文件打开、保存和对话框（桌面专属）

| 编号 | 操作 | 预期 | Windows 关注点 |
|---|---|---|---|
| F1 | Ctrl+O，打开 `scripts\fixtures\charts.xlsx` | 出现系统打开对话框，只列 xlsx 和 csv；文件打开 | 标签名应当只是文件名（**W1**） |
| F2 | 打开路径里带中文和空格的文件，比如 `C:\Users\<用户名>\Desktop\季度 预算.xlsx` | 能打开 | |
| F3 | 打开一个 CSV：UTF-8 的和 Excel 另存的 GBK 的各一个 | 两种编码都正常 | 表名应当是文件名（**W1**） |
| F4 | 看「最近打开」，点一条 | 显示文件名，能重新打开 | **W1** |
| F5 | 改一格，Ctrl+S | 没有保存失败的提示；同目录里没有残留的 `.sheetpi.tmp`；文件的修改时间更新了 | W7 |
| F6 | 新建工作簿，输入内容，Ctrl+S | 弹另存为对话框；默认文件名是工作簿名；不输扩展名也得到 `.xlsx` | 默认扩展名 **[待实测]** |
| F7 | 另存到桌面、文档、OneDrive 目录、带中文的路径、U 盘各一次 | 都能存；用 Excel 打开内容正确 | 受控文件夹访问（OneDrive 同步目录里存文件时看有没有同步冲突副本） |
| F8 | 在打开、另存为、导出的对话框里点取消 | 不生成文件，不报错 | |
| F9 | 同一个文件先在 Excel 里打开，再在 SheetPi 里 Ctrl+S | 提示保存失败，程序不崩，原文件没坏；关掉 Excel 后再保存成功 | W7，Windows 独有 |
| F10 | 在 SheetPi 里打开文件，用 Excel 改了存盘，再回 SheetPi 保存 | 提示文件被外部修改，可以覆盖或另存 | |
| F11 | 打开自动保存开关，改几格，等 15 秒以上 | 自动写回原文件 | |
| F12 | 从资源管理器拖一个 xlsx 进窗口；再拖多个（含一个 csv） | 各开一个标签，坏文件不拖累其他的 | 拖放路径是反斜杠（**W1**） |
| F13 | 应用没开的时候，在资源管理器里右键 xlsx → 打开方式 → SheetPi | SheetPi 启动并打开这个文件 | 文件关联 |
| F14 | 应用开着的时候，再交来一个 csv | 在原窗口里新开标签并切过去 | |
| F15 | 有未保存修改时点窗口的 × | 出保存、放弃、取消；选取消窗口不关 | 关闭握手在 Windows 上 **[待实测]** |
| F16 | 关掉标签、关掉应用以后，看 `%LOCALAPPDATA%\Temp\sheetpi-sparse\` | 稀疏模式的解压目录被清掉 | W10 |

### 6.5 导入、导出

| 编号 | 操作 | 预期 | Windows 关注点 |
|---|---|---|---|
| G1 | 导入 `scripts\fixtures\` 下的四个 xlsx（图表、图表集、散点图、带图片的） | 样式、合并、图表、图片都保留 | |
| G2 | 点工具栏的 CSV，导出当前工作表 | 弹保存对话框；文件带 UTF-8 BOM；用 Excel 双击打开中文不乱码 | |
| G3 | 打开单表 CSV，改一格，Ctrl+S 写回 | 还是 CSV 文本，带格式的数字写的是显示值 | |
| G4 | 多表工作簿的 CSV 来源文件按 Ctrl+S | 拒绝原路径写回，提示另存为 xlsx | |
| G5 | 另存的 xlsx 用 Excel 和 WPS 各打开一次 | 样式、合并、冻结、隐藏表、超链接、图表都在 | |
| G6 | 打开加密的、损坏的、`.xls` 旧格式的文件 | 有明确的错误提示，程序不崩 | |
| G7 | 页面面板里「导出 HTML」「导出 PNG」 | 得到文件，记下它落在哪个目录 | W16 |
| G8 | 技能中心里导出技能 | 得到 `sheetpi-skills.json`，记下目录 | W16 |

### 6.6 大数据（桌面原生、稀疏模式）

先造样例：`pnpm tsx scripts/make-big-xlsx.ts`（2 万行，给原生窗口用）；稀疏模式要更大的，`python scripts/perf/make-large-xlsx.py` 默认生成 100 万行乘 8 列的文件。

| 编号 | 操作 | 预期 | Windows 关注点 |
|---|---|---|---|
| H1 | 工具栏「原生」→ 选一个大 xlsx | 出原生只读窗口；翻页、SQL 查询、汇总都可用，解析期间界面不卡 | |
| H2 | 打开行乘列超过 100 万的文件，进稀疏模式（桌面端普通模式的上限，见 `src/limits.ts`） | 能浏览；改一格后 Ctrl+S 写回；Excel 能打开存出来的文件 | 稀疏保存走的是 Rust 里的改名覆盖（W7）；记一下从点开到出数据的秒数 |
| H3 | 用 H1、H2 各开一次放在中文加空格路径下的大文件 | 同上 | |
| H4 | 强行结束进程（任务管理器）以后再启动 | 残留的解压目录会留着，超过一天才清 | W10 |

### 6.7 AI 能力

| 编号 | 操作 | 预期 | Windows 关注点 |
|---|---|---|---|
| I1 | 设置 → 智能，填 DeepSeek Key，看连接状态 | 已连接 | 页面源是 `http://tauri.localhost`，跨域行为和 Mac 可能不同 **[待实测]** |
| I2 | 退出再启动 | Key 还在，不用重填 | 数据在 `%LOCALAPPDATA%\com.hz.sheetpi\EBWebView\` |
| I3 | Ctrl+J 开侧栏，问一个问题 | 流式回复；表格、代码块、复制按钮正常 | |
| I4 | 下任务型的指令：做汇总、排序、筛选、改格式、建图 | 应用执行；权限档位和删除类确认都在；能撤销 | |
| I5 | 让 AI 看选区或图表（截图） | 截图能发出去 | 截图走 canvas，在 WebView2 上 **[待实测]** |
| I6 | 点 AI 回复里带 `&` 的链接，比如搜索结果的地址 | 系统默认浏览器打开**完整**的地址 | **W2**，现状下预期只打开到 `&` 之前 |
| I7 | 设置里打开联网搜索，问一个时效性问题 | 回复上方列出搜过的关键词和来源 | 可选，看套餐 |
| I8 | 配一个本机的 OpenAI 兼容服务（有 LM Studio、Ollama 之类才测） | 对话正常 | 这条路走原生命令 `sheetpi_local_chat`，是 12-13 新加的，两个平台都还没验证过 |
| I9 | 设置 → 通用，导出使用日志 | 得到 `sheetpi-log-日期.json`，记下它落在哪个目录 | W16 |

### 6.8 语音

| 编号 | 操作 | 预期 | Windows 关注点 |
|---|---|---|---|
| V1 | 第一次点麦克风 | WebView2 弹出麦克风的权限询问；允许后开始录音 **[待实测]** | macOS 是系统弹窗，这里换成 WebView2 自己的；记下弹窗长什么样 |
| V2 | 点麦克风说一句话 | 识别结果正确，按语音执行或回复 | |
| V3 | 开播报 | 有声音 | 要系统装了中文语音；没有的话听它退回到什么声音 |
| V4 | 权限弹窗选拒绝 | 有友好提示，界面不卡；能找到重新允许的办法 | 重新允许的路径要记下来（可能在 WebView2 的站点数据里） |
| V5 | 停止录音或关掉面板以后，看系统的麦克风使用指示 | 指示熄灭，没有泄漏的麦克风 | |
| V6 | 开唤醒监听或实时对话，把窗口最小化 | **[待实测]** 还在听，还是被系统压慢了 | Chromium 对后台页面有定时器节流 |

### 6.9 环境和安全

| 编号 | 操作 | 预期 | Windows 关注点 |
|---|---|---|---|
| Z1 | 装完、跑完一轮以后看 Windows 安全中心的保护历史 | 没有针对 SheetPi 的告警或隔离 | |
| Z2 | 机器上如果装了 360、电脑管家、火绒之类的 | 安装包和主程序不被拦；连续保存不出现偶发失败 | |
| Z3 | 把安装包拷到另一台干净的 Windows 11 机器（没有开发环境，也没装过 VC++ Redistributable）安装并启动，再开一个大文件 | 能用，原生窗口和稀疏模式都能用。这才证明不依赖构建机上的运行库 | W12 |

### 6.10 构建机上能跑的自动化回归

| 套件 | 命令 | 说明 |
|---|---|---|
| Node 单元测试 | `pnpm tsx scripts/test-<名字>.ts`（README「运行」一节列的那批） | 和平台无关，直接能跑 |
| Rust 单元测试 | 先 `pnpm tsx scripts/make-big-xlsx.ts`，再 `cd src-tauri; cargo test` | 另起一套 debug 编译，10–20 分钟；首轮可以跳过 |
| 浏览器端到端 | 装 Python 3 和 Playwright 以后 `python scripts/e2e.py` | 333 项，跑在 Chromium 上，和 WebView2 同内核，比 Mac 上的 WKWebView 更接近 Windows 桌面版 **[待实测，脚本没在 Windows 上跑过]** |
| 桌面探针 | `audit-tools/probes/desktop_probe.py` | Windows 上跑不了（W5） |

## 7. 排障速查

### 7.1 构建期

| 现象 | 原因 | 处理 |
|---|---|---|
| `error: linker 'link.exe' not found`，或提示 `Microsoft Visual C++ is required` | Build Tools 没装，或者装的时候没勾「使用 C++ 的桌面开发」 | 重跑 2 节的第 4 条命令；用 `vswhere.exe` 那一行确认 |
| `libduckdb-sys`、`zstd-sys`、`ring` 的构建脚本失败，找不到 `cl.exe` | 同上 | 同上 |
| 构建脚本报 `rc.exe` 找不到（`os error 2`） | 没有 Windows SDK | 在 Visual Studio Installer 里给 Build Tools 加一个 Windows SDK（10.0.19041 以上） |
| 编译中途机器卡死或被杀 | LTO 链接时内存不够 | 关掉别的程序；内存 8 GB 的机器会很难受 |
| 链接时报 `unresolved external symbol __imp_…`，符号来自 DuckDB 的 C++ 代码 | Tauri 默认的「VC 运行库静态链接」和 `/MD` 编出来的 C++ 目标文件没对上（W12） | 设 `$env:RUSTFLAGS = "-C target-feature=+crt-static"` 以后重新打包：Rust 和 `cc` 都会改用静态运行库，和 Tauri 的那组链接参数是配套的。代价是整个依赖图要重编一遍。另一个办法只改配置、只重新链接：在 `tauri.windows.conf.json` 里写 `"build": { "windows": { "staticVCRuntime": false } }`，再写 `"bundle": { "windows": { "bundleVCRuntime": true } }`，让安装包把 VC++ 运行库的 DLL 放在主程序旁边，目标机器不用另装 **[已核实]** |
| 报 `icons/icon.ico not found` | 图标文件不在 | 确认 `src-tauri\icons\icon.ico` 存在；它在仓库里，一般不会出现 |
| `failed to download`、`nsis-3.13.zip`、`wix314-binaries.zip` 超时 | 打包器第一次运行要从 GitHub 下工具 | 见 7.2 |
| `Failed to bundle app with makensis` | 多半是工具目录坏了，或路径里有中文 | 删掉 `%LOCALAPPDATA%\tauri\NSIS` 重来；还是不行就加 `useLocalToolsDir` |
| `failed to run light.exe` | VBSCRIPT 可选功能没开 | 设置 → 系统 → 可选功能 → 更多 Windows 功能 → VBSCRIPT |
| 打包结束只有 `sheetpi.exe`，没有 `bundle\nsis` | 没加 `--bundles`，配置里的目标又是 macOS 的 | `pnpm tauri build --bundles "nsis"` |
| 报 `package ... not found`、`cargo` 更新了 `Cargo.lock` | pnpm 或 cargo 的版本和 Mac 不一致 | `git status` 看 lockfile 有没有被改；pnpm 用 11.x |
| 编译器输出里的中文是乱码 | 控制台代码页不是 UTF-8 | 换成 Windows Terminal；或者先 `chcp 65001` |
| 在 Mac 上没问题，到 Windows 上 Rust 代码报错 | 平台条件代码的问题 | 先对照第 4 节；确认不是基线本身编不过（见附录 B） |

### 7.2 打包器的 GitHub 下载不通

打包器下载 NSIS 和 WiX 时认两种办法 **[已核实]**：

```powershell
# 办法一：走本机的代理（标准的环境变量）
$env:HTTPS_PROXY = "http://127.0.0.1:7890"

# 办法二：换成 GitHub 加速镜像（前缀式）
$env:TAURI_BUNDLER_TOOLS_GITHUB_MIRROR = "https://ghfast.top"

# 两个都只在当前终端窗口有效；设完重跑 pnpm tauri build --bundles "nsis"
```

都不行就手动放进去（文件会校验哈希，只要文件对就行）：

| 下载 | 放到 |
|---|---|
| `https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.13/nsis-3.13.zip` | 解压出来的 `nsis-3.13` 目录改名成 `%LOCALAPPDATA%\tauri\NSIS` |
| `https://github.com/tauri-apps/nsis-tauri-utils/releases/download/nsis_tauri_utils-v0.5.3/nsis_tauri_utils.dll` | `%LOCALAPPDATA%\tauri\NSIS\Plugins\x86-unicode\additional\nsis_tauri_utils.dll` |
| `https://github.com/wixtoolset/wix3/releases/download/wix3141rtm/wix314-binaries.zip` | 直接解压到 `%LOCALAPPDATA%\tauri\WixTools314\` |

这三个地址 2026-12-13 从 Mac 上都访问得到，需要的话在 Mac 上下了再传过去。

### 7.3 运行期

| 现象 | 原因 | 处理 |
|---|---|---|
| 标签名和最近打开显示整条路径 | W1 | 修代码以后重新出包 |
| 双击链接只打开一半，或闪一下黑窗 | W2 | 同上 |
| 点了没反应、窗口白屏 | 启动即崩 | 看事件查看器（3.6 的最后一条命令）；直接运行 `src-tauri\target\release\sheetpi.exe` 复现 |
| 保存失败，提示里有 `os error 32` 或 `os error 33` | 目标文件被占用 | W7；确认是不是文件正开在 Excel 里，或者被杀毒软件扫着 |
| 保存到桌面、文档失败，别的地方正常 | 受控文件夹访问 | Windows 安全中心 → 病毒和威胁防护 → 勒索软件防护 |
| 安装包在别的机器上被拦，提示「Windows 已保护你的电脑」 | 没有签名 | 点「更多信息 → 仍要运行」；要根治就签名 |
| 第二个实例没把文件交给第一个 | 单实例插件 | 记下复现步骤；它是两个平台同一份代码 |
| 双击 xlsx 没用 SheetPi 打开 | 系统里已有选定的默认程序，或者选了 W3 的选项 b | 设置 → 默认应用 里手动选 |

## 附录 A. 依据

- 本机 cargo registry 里的源码：`tauri-2.12.5`（`src/scope/fs.rs`、`src/manager/webview.rs`）、`tauri-utils-2.10.2`（`src/config.rs`、`src/config/parse.rs`）、`wry-0.57.2`（`src/webview2/mod.rs`）、`tauri-plugin-fs-2.7.1`、`tauri-build-2.7.4`、`glob-0.3.4`、`libduckdb-sys-1.20000.2`、`objc2-0.6.5`、`cc-1.11.2`。
- GitHub 上 `tauri-apps/tauri` 仓库 `tauri-cli-v2.12.4` 标签：`crates/tauri-bundler/src/bundle/windows/nsis/`（`mod.rs`、`installer.nsi`、`FileAssociation.nsh`）、`…/msi/`（`mod.rs`、`main.wxs`、`languages.json`、`default-locale-strings.xml`）、`crates/tauri-bundler/src/utils/http_utils.rs`、`crates/tauri-cli/src/bundle.rs`、`crates/tauri-cli/src/interface/rust.rs`。
- 官方文档：<https://v2.tauri.app/start/prerequisites/>、<https://v2.tauri.app/distribute/windows-installer/>、<https://v2.tauri.app/distribute/sign/windows/>。
- 版本要求：Vite 等包的 `engines` 是从 npm registry 查的；Rust 的最低版本取自各 crate 的 `Cargo.toml`；NSIS、WiX、WebView2 引导程序的下载地址都做过探测。
- 本仓库：`cargo metadata --locked` 通过；`cargo tree --target x86_64-pc-windows-msvc` 能完整解析；`git ls-files --eol` 显示文本文件全是 LF；没有大小写冲突的路径。

## 附录 B. 没有验证的事

- **没有在 Windows 上实编**。Mac 上没法做：Windows 目标需要 MSVC 的 C++ 编译器。「正式包不带 feature 就能编过」是读代码得出的判断，依据是第 4 节「本仓库已经处理好的」那一份清单。
- **基线提交本身没有重新编译验证**。`3b51190` 是 12-13 的 WIP 提交，新增了 `ureq` 依赖和原生命令 `sheetpi_local_chat`；我只看了主检出目录，那里最近一次产出的正式主程序是 12-09 的。如果 Windows 上第一次构建就失败、报错又和平台无关，先回 Mac 上跑一遍 `cd src-tauri && cargo test` 和 `pnpm build` 确认基线，修好以后按 3.2 的办法传一个增量 bundle 过去。
- 所有耗时、内存占用、安装包体积都是估计。
- WebView2 的权限弹窗、浏览器快捷键、IME、后台节流、文件关联在资源管理器里的实际表现，都要到小新机上才能确认。

## 附录 C. MSI 里 Tauri 自带文字的中文化（可选）

`wix.language` 设成 `zh-CN` 以后，WiX 自带的向导页是中文，但 Tauri 自己的四句（启动应用、降级提示、加 PATH、安装功能）还是英文，除非给一个 `localePath`。要做的话新增 `src-tauri/windows/wix/zh-CN.wxl`，内容里直接写产品名（占位符不会被替换）：

```xml
<?xml version="1.0" encoding="utf-8"?>
<WixLocalization Culture="zh-CN" Codepage="936" xmlns="http://schemas.microsoft.com/wix/2006/localization">
  <String Id="LaunchApp">启动 SheetPi</String>
  <String Id="DowngradeErrorMessage">这台电脑上已经装了更新版本的 SheetPi。</String>
  <String Id="PathEnvVarFeature">把 SheetPi 所在目录加入 PATH 环境变量，这样可以在任何位置运行它。</String>
  <String Id="InstallAppFeature">安装 SheetPi。</String>
</WixLocalization>
```

然后在 `tauri.windows.conf.json` 里写 `"wix": { "language": { "zh-CN": { "localePath": "windows/wix/zh-CN.wxl" } } }`。
