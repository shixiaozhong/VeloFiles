#Requires -Version 7.0
# Use the tag-specific assets so older release pages always download their own version.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Repository,
  [Parameter(Mandatory)][string]$Tag,
  [Parameter(Mandatory)][string[]]$AssetNames
)
$ErrorActionPreference = 'Stop'
if ($Tag -cnotmatch '^v[0-9]+\.[0-9]+\.[0-9]+[-a-zA-Z0-9.+]*$') { throw "Invalid release tag: $Tag" }
$version = $Tag.Substring(1)
$base = "https://github.com/$Repository"
function Get-ReleaseDownload([string]$Name) {
  if ($Name -cnotin $AssetNames) { throw "Missing release asset: $Name" }
  return "$base/releases/download/$([uri]::EscapeDataString($Tag))/$([uri]::EscapeDataString($Name))"
}

$x64Setup = Get-ReleaseDownload "VeloFiles-$Tag-windows-x64-setup.exe"
$armSetup = Get-ReleaseDownload "VeloFiles-$Tag-windows-arm64-setup.exe"
$x64Zip = Get-ReleaseDownload "VeloFiles-$version-windows-x86_64.zip"
$armZip = Get-ReleaseDownload "VeloFiles-$version-windows-aarch64.zip"
$checksums = Get-ReleaseDownload 'SHA256SUMS.txt'

@"
## Downloads · 下载

| Windows 10 / 11 | Installer · 安装版（推荐） | Portable · 便携版 |
| --- | --- | --- |
| **Intel / AMD** | **[x64 Setup.exe]($x64Setup)** | [x64 Portable.zip]($x64Zip) |
| **Snapdragon / ARM64** | **[ARM64 Setup.exe]($armSetup)** | [ARM64 Portable.zip]($armZip) |

[SHA-256]($checksums) · [Changelog]($base/blob/$Tag/CHANGELOG.md) · [中文更新日志]($base/blob/$Tag/CHANGELOG.zh-CN.md)

<details>
<summary>Installation and updates · 安装与更新</summary>

The installer sets up the indexing service. For portable use, extract the entire ZIP and run **VeloFiles.exe**. The app handles update manifests and patches automatically.

安装版会配置索引服务。使用便携版时，请完整解压 ZIP 后运行 **VeloFiles.exe**。更新清单和补丁由应用自动处理。

[Official plugins · 官方插件](https://github.com/shixiaozhong/VeloFiles-Plugins/releases) — Settings → Plugins · 设置 → 插件

Using v0.8.0 or earlier? Upgrade VeloFiles to receive new plugin updates.

使用 v0.8.0 或更早版本时，请先升级主程序以获取新的插件更新。

</details>

<details>
<summary>Restore File Explorer or Win+E after uninstalling · 卸载后恢复资源管理器或 Win+E</summary>

If folders or Win+E no longer open after uninstalling an older version (#23), sign in to the affected Windows account. Run **Setup.exe** to reinstall VeloFiles in the original folder, then uninstall it from Windows Settings. You can skip launching the app.

如果卸载旧版后无法打开文件夹或使用 Win+E，请用原 Windows 账户运行 **Setup.exe**，安装到原目录后从 Windows 设置中卸载 VeloFiles。无需启动应用。

</details>
"@
