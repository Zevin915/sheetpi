# 发版清单（Release Checklist）

> 2026-12-31（v0.2.1）主人定稿。**每次发版照单走，做完一项勾一项**。
> 起因：0.2.0 发版时漏更新了官网下载文件名与 app.sheetpi.com/app/ 的版本字样，吃过亏。

每次发版（Windows exe 由小新侧构建，Mac dmg 由呱呱侧构建）：

- [ ] **① 版本三处 bump**（三处必须同步，漏一处产物版本就不一致）：
  - [ ] `src-tauri/tauri.conf.json` 的 `"version"`
  - [ ] `package.json` 的 `"version"`
  - [ ] `src-tauri/Cargo.toml` 的 `[package] version`
  - [ ] `src-tauri/Cargo.lock` 随构建自动更新，不用手改，但要进提交
- [ ] **② Windows 构建**（小新侧）：`npx tauri build --bundles nsis`
  → 产物 `src-tauri/target/release/bundle/nsis/*.exe`
  （不动 `bundle.targets`，CLI 参数覆盖即可；Mac 侧走 `--bundles dmg`）
- [ ] **③ Windows 静默安装 + 版本验证**（小新侧）：
  - [ ] 先退出正在跑的 SheetPi（含托盘）
  - [ ] `powershell Start-Process <exe> -ArgumentList '/S' -Wait`
  - [ ] 验证卸载表 `DisplayVersion`（注册表 `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\SheetPi` 或 HKCU）= 新版本
  - [ ] 验证安装 exe 的 `ProductVersion`（`(Get-Item <安装路径>).VersionInfo.ProductVersion`）= 新版本
- [ ] **④ 代码交付**：`git bundle` 打包交呱呱（origin 就是本地 bundle，**不直接 push**）；
  GitHub 侧推 [Zevin915/sheetpi](https://github.com/Zevin915/sheetpi)（deploy key 已配）
- [ ] **⑤ 更新官网 sheetpi.com**（`../sheetpi-site/`，EdgeOne Makers）：
  - [ ] **exe / dmg 下载文件名两处都要换**（zh / en 两个语言段各一处）
  - [ ] zh / en 功能段有新功能就同步文案（改文案前先读 `sheetpi-site/定位与官网原则.md`）
  - [ ] 部署：`cd ../sheetpi-site && edgeone makers deploy . --name sheetpi -a overseas --json`
  - [ ] 验收：`curl -sS -I https://sheetpi.com` 返回 200，页面上新文件名可下载
- [ ] **⑥ 更新 app.sheetpi.com/app/（网页版）**：**同一次 EdgeOne 部署覆盖**（⑤ 那条命令带上），
  注意页面里的**版本字样**也要换；验收：打开 https://app.sheetpi.com/app/ 看版本号
- [ ] **⑦ Mac dmg 由呱呱出**：`pnpm tauri build --bundles dmg`；
  装机走 `bash scripts/install-app.sh`（规矩见 [DEVELOPMENT.md](DEVELOPMENT.md) §装机）

提交信息惯例：`chore(release): v<版本> <一句话主题>`（尾行 `Agent: 小新`），不 push origin。
