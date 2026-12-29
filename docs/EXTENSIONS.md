# VeloFiles 官方扩展

主程序、内部 SDK 和官方插件在同一仓库维护。只接受 VeloFiles 官方签名的插件，包括从本地文件安装的包。插件兼容性由扩展 API 决定，插件版本与主程序版本独立。

| 路径 | 职责 |
| --- | --- |
| `src/store/plugins/` 和 `ext/plugin-host/` | 验签、授权、安装、扩展插槽、服务与生命周期 |
| `sdk/` | 内部接口、清单规范、Rust 库、签名器与宿主共用的校验逻辑 |
| `plugins/<name>/` | 单个官方插件的清单、界面和原生代码 |
| `shared/` | 插件在 project.json 中声明的共享库 |
| `integration/overlay/` | 仅在隔离测试副本中使用的集成测试和夹具 |

主程序通过 SDK 提供能力，禁止直接导入插件或其共享库。插件不依赖主程序源码。未安装的插件仅可能出现在市场索引中，没有业务代码进入主程序包。NSH 界面扩展与宿主共享虚拟机，原生工作进程在 Windows AppContainer 中运行。
## 启用与禁用

- 启动时，宿主读取启用状态并核对安装记录与签名，在调用 NSH 的扩展激活接口前移除已禁用的运行时副本。禁用期间更新只替换安装包，首次启用时才加载界面并确认更新。
- 设置页与快速预览共用 `setPluginEnabled`。它立即切换可用状态，按顺序处理运行时卸载和加载。需要使用新界面的代码应等待返回的 Promise。
- 禁用时，宿主停止原生服务、进程池和一次性任务，注销界面、事件及服务，释放任务和轮询通道。插件自建的定时器、监听和缓存由 `features.stop` 清理。异步回调应检查所属实例是否仍然有效，避免重新启动任务。
- 已签名的安装包和用户设置保留，重新启用无需下载。NSH 界面代码共享虚拟机，卸载不会强制清空虚拟机的模块缓存，也不保证进程内存立即回落。

## 本地验证

在仓库根目录使用 PowerShell 7、Python 3、Git、NSH 0.11.1 和 Rust MSVC。首次构建需要获取工具链依赖。

~~~powershell
nsh check
nsh build
./tests/plugin-boundaries.ps1
./tests/core-only.ps1
~~~

最后一项在不含插件、共享库、签名器和市场索引的目录中构建并测试文件操作。修改 [清单规范](../sdk/manifest.schema.json) 后，运行 `python scripts/generate-plugin-schema.py` 并同步提交生成的类型和[字段文档](../sdk/MANIFEST.md)。

~~~powershell
./tests/check.ps1
./tests/test-release.ps1 -Destination .nsh/signed
./tests/windows-extensions.ps1
./tests/integration.ps1 -SignedStage .nsh/signed
~~~

若要单独检出一个插件的构建输入，运行 `./scripts/export-plugin-source.ps1 -Name smart-collections -Destination .nsh/one-plugin`。输出目录仅包含该插件、声明的共享库、内部 SDK 和打包所需配置。正式打包仍需要仓库外的签名密钥。

签名测试请使用新目录。临时密钥只用于测试副本，不修改正式公钥。集成测试可加 `-Suite pluginUpdates` 选择单个套件。单插件构建、权限及发版见[官方插件指南](PLUGINS.md)。
