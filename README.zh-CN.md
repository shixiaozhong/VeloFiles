<div align="center">

<img src="assets/icon.png" alt="VeloFiles 图标" width="84" />

# VeloFiles

**基于 Native Shell (NSH) 与 Rust 构建的轻量级原生 Windows 文件管理器。**

多标签与双栏 · 文件暂存架 · 空格预览 · 拼音搜索 · 磁盘分析 · 插件扩展

[English](README.md) · 简体中文

[![CI](https://github.com/shixiaozhong/VeloFiles/actions/workflows/ci.yml/badge.svg)](https://github.com/shixiaozhong/VeloFiles/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/shixiaozhong/VeloFiles?display_name=tag)](https://github.com/shixiaozhong/VeloFiles/releases)
[![Downloads](https://img.shields.io/github/downloads/shixiaozhong/VeloFiles/total?color=8B5CF6)](https://github.com/shixiaozhong/VeloFiles/releases)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%2F%2011%20(x64%20%26%20ARM64)-0078D6)](#下载与安装)
[![Built with](https://img.shields.io/badge/built%20with-NSH%20%2B%20Rust-F74C00)](docs/DEVELOPMENT.zh-CN.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-22C55E)](LICENSE)

[下载 Windows 版](https://github.com/shixiaozhong/VeloFiles/releases/latest) · [官网](https://shixiaozhong.github.io/VeloFiles/) · [主要功能](#主要功能) · [界面截图](#界面截图) · [插件](#插件) · [开发指南](docs/DEVELOPMENT.zh-CN.md) · [更新日志](CHANGELOG.zh-CN.md)

</div>

---

## 主要功能

- **主题风格** — 在「设置 → 外观」中切换主题。默认使用 WinUI，另有 VeloFiles 经典、Apple、shadcn、Material 和 HeroUI。颜色模式和强调色单独保存。
- **多标签与双栏**　在标签页之间切换文件夹，或把两个文件夹并排打开，直接在左右两栏之间拖放文件。
- **Windows 地址栏**　按 Ctrl+L 输入 `..`、`%APPDATA%` 或 `shell:startup` 跳转，也可以输入 `cmd` 在当前目录打开命令提示符，或用 `notepad "会议 记录.txt"` 打开文件。
- **文件暂存架**　从不同文件夹挑选文件，收集到暂存架后，一次复制、移动或打包。
- **文件搜索**　输入拼音首字母查找文件，按扩展名或标签筛选结果。VeloFiles 自动维护搜索索引。
- **空格预览**　选中文件按空格，直接查看图片、视频、PDF 或代码，用方向键切换到下一个文件。
- **批量重命名**　一次替换多个文件名中的文字，或给整组照片连续编号。应用前可预览新名称，检查是否重名。
- **压缩包浏览**　像打开文件夹一样浏览 ZIP、7z 和 RAR，拖出需要的文件即可解压。
- **磁盘空间分析**　通过色块大小看出哪些文件夹最占空间，逐层查找大文件，或扫描重复文件。
- **[插件](#插件)**　通过插件预览 3D 模型与 PSD/RAW 文件、批量转换图片或查看 Git 文件状态。

## 界面截图

<p align="center">
  <a href="docs/shots/readme/workspace-zh-CN.png"><img src="docs/shots/readme/workspace-zh-CN.png" alt="双栏文件管理界面，底部暂存架中有三幅插画" width="560"></a>
</p>

<details>
<summary>更多截图 · 空格预览、批量重命名与磁盘空间分析</summary>

<table>
<tr>
<td width="33%" valign="top">
  <p><a href="docs/shots/readme/preview-zh-CN.png"><img src="docs/shots/readme/preview-zh-CN.png" alt="深色模式下预览 Alpine.svg 山景插画" width="100%"></a></p>
  <strong>按空格预览</strong>
</td>
<td width="33%" valign="top">
  <p><a href="docs/shots/readme/rename-zh-CN.png"><img src="docs/shots/readme/rename-zh-CN.png" alt="预览九幅插画从 Landscape_01 开始的连续编号" width="100%"></a></p>
  <strong>批量重命名</strong>
</td>
<td width="33%" valign="top">
  <p><a href="docs/shots/readme/disk-zh-CN.png"><img src="docs/shots/readme/disk-zh-CN.png" alt="磁盘分析图中，视频素材占用的空间最大" width="100%"></a></p>
  <strong>查看磁盘占用</strong>
</td>
</tr>
</table>

</details>

## 插件

VeloFiles 支持经过签名的原生插件和审核过的 [NSH 界面扩展与混合插件](docs/EXTENSIONS.md)。搜索 `.stl` 可以找到「文件预览扩展」，安装后按空格即可预览 3D 模型。

<p align="center">
  <a href="docs/shots/readme/plugins-zh-CN.png"><img src="docs/shots/readme/plugins-zh-CN.png" alt="设置中的插件列表、搜索框和分类筛选" width="560"></a>
</p>

<details>
<summary>查看全部插件</summary>

| 插件 | 用途 |
| --- | --- |
| [文件预览扩展](plugins/file-preview-pack) | 按空格查看 STL、OBJ、GLB、glTF 和 3MF 模型，预览 XLSX、DOCX 和 JSONL。 |
| [PSD 与相机 RAW 预览](plugins/raw-psd-preview) | 预览 PSD、PSB 和主流相机 RAW 照片，支持缩略图、详情面板和空格预览。 |
| [Git 仓库集成](plugins/git-integration) | 查看文件和目录状态角标、当前分支及领先或落后的提交数。 |
| [文件哈希校验](plugins/file-hasher) | 计算 MD5、SHA-1、SHA-256 或 SHA-512，与剪贴板中的校验值比对。 |
| [图片批量转换与压缩](plugins/image-tools) | 批量转换图片格式和尺寸，调整 JPEG 质量或移除 EXIF 信息。 |
| [个性壁纸与透明度](plugins/ambient-wallpaper) | 选用本地图片或轮换文件夹中的壁纸，调整模糊度和面板透明度。 |
| [目录树导出](plugins/export-tree) | 以 Markdown 或 ASCII 复制目录树，可限制层级并设置忽略规则。 |
| [批量顺序编号](plugins/batch-number) | 给文件或文件夹添加连续编号前缀，可指定起始值和分隔符。 |
| [智能合集](plugins/smart-collections) | 按筛选规则跨文件夹浏览文件，保留文件的原始位置。 |
| [自动整理](plugins/smart-organize) | 预览并执行整理规则，监听新增文件，或按类型归档所选文件。 |
| [开发者路径复制工具](plugins/dev-snippets) | 把选中项的路径复制为 POSIX 路径、JSON 数组或 Markdown 链接。 |

</details>

<details>
<summary>如何安装插件和查看运行状态？</summary>

- 在「运行监控」中查看耗时、CPU、内存和 I/O 占用，在「已安装」中更新或停用插件。
- 在「设置 → 插件 → 浏览插件」安装插件，或从本地安装经过签名的 `.vfplugin` 安装包。VeloFiles 只安装和运行通过官方签名验证的插件。原生进程在 Windows AppContainer 中运行。经过审核的 [NSH 界面扩展](docs/EXTENSIONS.md)与主程序共享权限。安装前可查看 VeloFiles 提供的文件访问范围和操作权限。

</details>

## 下载与安装

在 [GitHub Releases](https://github.com/shixiaozhong/VeloFiles/releases/latest) 选择适合你的 Windows 10 或 11 电脑的版本。

- 使用 Intel 或 AMD 电脑，选择 `x64-setup.exe` 结尾的安装包。使用 ARM 电脑，选择 `arm64-setup.exe`。
- 想用**便携版**，请下载对应的 ZIP（x64 选 `x86_64`，ARM64 选 `aarch64`），完整解压后运行 `VeloFiles.exe`。

<details>
<summary>如何验证安装包是否完整？</summary>

在下载目录中运行以下命令，将对应安装包的哈希值与同一版本的 `SHA256SUMS.txt` 比对。

```powershell
Get-FileHash .\VeloFiles-v*-windows-*-setup.exe -Algorithm SHA256
```

</details>

## 常见问题

<details>
<summary>全盘搜索和自动计算文件夹大小是怎么工作的？</summary>

- **后台索引服务** — Windows 安装包会配置 `VeloFilesIndexService`，在全盘搜索和自动计算文件夹大小之间共享持久化的 NTFS 与 ReFS 索引。便携版启动时不会自动安装服务。没有可用服务且当前进程没有管理员权限时，搜索覆盖常用用户文件夹，文件夹大小通过递归扫描计算。
- **独立开关** — 全盘搜索已内置，**显示文件夹大小**和**快速启动器**可单独开启。开启**快速启动器**后可设置唤起悬浮窗的全局快捷键；关闭后仍可用 **Ctrl+K** 进行全盘搜索。旧版已关闭搜索的用户会保留原选择，直到在设置中点击**启用内置搜索**。
- **按卷状态与维护** — 在 **设置 → 搜索与启动器 → 索引状态** 中可查看各磁盘的索引状态、重建索引或清理磁盘快照。**安装服务**、**更新服务**或**修复服务**按钮仅在需要时显示。

</details>

<details>
<summary>如何设为默认文件夹打开程序、启用 Win+E 或让外部应用导航？</summary>

- 在 **设置 → 常规 → 启动与系统集成** 中可开启**用 VeloFiles 打开文件夹**与**用 Win+E 打开 VeloFiles**（或**Win+E 和文件资源管理器图标也打开 VeloFiles**）。所有系统集成均为当前用户级配置（无需 UAC），随时关闭即可还原系统文件资源管理器。
- 若希望关闭主窗口后仍能通过 **Win+E** 唤起，请同时开启**关闭窗口后继续在后台运行**。
- 如需允许本机同一用户下的外部工具读取标签页路径、打开文件夹或定位文件，可在 **设置 → 常规** 中开启**允许外部应用导航**（默认关闭）。

</details>

<details>
<summary>卸载旧版后，打不开文件夹或 Win+E 失效怎么办？</summary>

1. 登录出现问题的 Windows 账户，从 [GitHub Releases](https://github.com/shixiaozhong/VeloFiles/releases) 下载新版 `setup.exe` 安装包。便携 ZIP 不含卸载程序。
2. 将 VeloFiles 安装到**原安装目录**，默认是 `%LOCALAPPDATA%\Programs\VeloFiles`。无需启动应用或重新启用文件夹和 Win+E 接管。
3. 在 Windows「设置 → 应用」中卸载 VeloFiles，再试试打开文件夹和按 `Win+E`。如仍有问题，请在 [#23](https://github.com/shixiaozhong/VeloFiles/issues/23) 反馈。

</details>

## 反馈与贡献

遇到问题时，请在[问题反馈](https://github.com/shixiaozhong/VeloFiles/issues/new?template=bug_report.yml)中说明 Windows 版本、VeloFiles 版本和复现步骤。也欢迎[提出功能建议](https://github.com/shixiaozhong/VeloFiles/issues/new?template=feature_request.yml)。

想参与开发？请参阅[开发指南](docs/DEVELOPMENT.zh-CN.md)、[插件开发协议](docs/PLUGINS.md)和[设计说明](DESIGN.md)。

## 致谢

感谢 [shadcn-nsh](https://github.com/aningdev/shadcn-nsh) 提供主题系统和通用控件。

感谢 [Native Shell (NSH)](https://nsh.dev/) 团队提供原生桌面框架，感谢 [Rust](https://www.rust-lang.org/) 社区维护 VeloFiles 所依赖的工具和库，也感谢 [Lucide](https://lucide.dev/) 贡献界面图标。

感谢每一位[贡献者](https://github.com/shixiaozhong/VeloFiles/graphs/contributors)，也感谢所有提交问题、分享复现步骤、测试新版本和提出改进建议的用户。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。

## Star 趋势

<a href="https://www.star-history.com/#shixiaozhong/VeloFiles&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=shixiaozhong/VeloFiles&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=shixiaozhong/VeloFiles&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=shixiaozhong/VeloFiles&type=Date" />
  </picture>
</a>
