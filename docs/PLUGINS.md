# VeloFiles 官方插件开发与发布

VeloFiles 仅支持官方插件，包括纯原生、纯界面和混合插件。请参阅 [NSH 界面扩展与 SDK](EXTENSIONS.md)。主程序负责插件管理、验签与授权。原生工作进程通过标准输入输出处理请求。文件预览扩展和图片工具复用工作进程。Git、智能合集和自动整理按需启动常驻服务。

## 插件目录与代码结构

- 主程序单独构建时不读取插件源码。发布包可通过 VELOFILES_PLUGIN_REGISTRY 嵌入索引快照。开发环境只读取打包步骤生成的 .nsh/plugins/catalog.dev.json。没有索引时初始列表为空，仍可刷新市场或安装受信任的本地包。
- `scripts/package-plugins.ps1` 通过 `sign_plugin --catalog` 读取源码目录，逐包核对签名和源清单，再补充大小与 SHA-256。主程序发布时只使用已发布插件的索引。插件身份取决于包的签名。
- `src/store/plugins/` 按目录、注册状态、设置、迁移、安装、动作和预览划分。`index.ts` 保留统一的导出入口。

## 运行与故障处理

| 调用 | 等待上限 | 响应上限 |
| --- | --- | --- |
| 二进制预览 | 20 秒 | 64 MiB，包含模型顶点数据 |
| 二进制动作 | 30 秒 | 4 MiB |
| Git 和智能合集服务 | 每条请求 5 秒 | 每行 8 MiB |

- 插件之间不共享进程。预览进程空闲 30 秒后回收，动作进程空闲 60 秒后回收，每秒检查一次。每个进程最多处理 256 次请求。
- 进程池最多保留 8 个进程，满时先回收最久未用的空闲进程。同一插件最多同时执行两个复用请求，每个进程一次只处理一个。达到并发上限时新请求会收到忙碌错误。
- 一次性调用与复用调用共用 8 个并发名额。每个插件使用单独的 Windows 作业对象，限制为 1 个进程、1 GiB 提交内存。超过限制可能导致创建失败、内存分配失败或本次任务中止。
- 超时、管道中断、帧序号或长度错误时，宿主会终止故障进程树。连续 3 次通信失败会暂停该插件的复用请求 30 秒。收到合法响应会清零计数，停用插件会终止其进程并重置计数。Git 服务失败后会清除旧会话并延迟重新探测，重试间隔从 1 秒逐步增加至 30 秒。
- 文件写入可能在插件失败前已生效。宿主不会自动重放失败的动作，也无法保证回滚。所有插件进程都在无附加能力的 Windows AppContainer 中运行。宿主只通过对应策略提供访问。

## 运行监控

在「设置 → 插件 → 运行监控」查看本次应用会话的数据。打开页面后每两秒采样一次，关闭页面后停止采样。监控不会记录文件路径、请求内容和插件输出。

- 每个插件显示已完成的调用数、复用率、平均耗时、最近 100 次调用的 P95、传输失败数、其中的超时数及熔断次数。传输成功但业务返回错误仍算成功传输。
- 每个进程显示 PID、存活时间、进程工作集，以及 Windows 作业对象的 CPU、峰值提交内存和累计 I/O。I/O 包含管道通信，CPU 从第二次采样开始显示。短任务结束后只保留调用统计。
- 「停止进程」清理空闲工作进程和服务。再次使用时会按需启动。可在「已安装」页面禁用插件。

## 安装审查、签名与发布者

用户通过设置或快速预览发起安装和更新时，宿主先在临时目录校验实际内容。确认后重新提取、核对授权摘要并安装。拒绝时保留原版本。新安装的目录带有宿主生成的 `.vf-approved` 摘要，扫描及启动时重新校验。该文件不可打包。扩展 API 1.0 及包含界面的官方包必须具备匹配的 `.vf-approved` 摘要；仅更早版本的纯原生官方包允许在无摘要时通过官方签名校验兼容。拥有用户目录写权限的程序仍可能删除或修改本地记录。

- `plugin.sig` 为必需的 Ed25519 签名信封。签名覆盖按文件名排序的相对路径和 SHA256 清单，包括 `plugin.json`、入口和资源，排除签名本身和本地授权记录。下载包 SHA256 继续独立校验。
- 签名工具与宿主共同读取仓库根目录的 `official-keys.json`，其中每一项都是 Base64 编码的 32 字节 Ed25519 官方公钥。不要把私钥写入仓库。清单中的 `official` 或作者名称不能自行授予认证标识。
- official 命名空间保留给内置官方公钥。只接受 `official.<name>` 格式的 ID。所有包都要通过外层验签，包含界面的包还需要通过 NSH 子证书验证。
- 未知密钥、签名错误、签名与命名空间不匹配均拒绝安装。已签名版本拒绝未签名覆盖。签名只证明来源和内容完整性，不能取代系统级隔离。

### 旧版插件迁移

旧版未签名官方插件、已验签的旧版脚本插件及未声明沙箱的原生插件都会暂停运行。扫描时只返回待迁移的插件 ID，旧脚本永远不会加载。未通过验签或本地授权记录异常的已签名插件无法使用该迁移路径。

只有内置目录中已知的旧 ID 会显示更新提示。旧插件不能参与预览、右键动作或后台服务。签名损坏、授权摘要不符的目录也会被阻止，不会作为普通旧版列出。

在「设置 → 插件 → 已安装」中选择「更新至沙箱版」，逐项核对发布者和权限。同版本也可以更新。用户取消或验签失败时保留旧目录和偏好。安装成功后按插件 ID 沿用设置和启用状态。

旧的 `official.model3d-preview` 由 `official.file-preview-pack` 替代。两者并存时只提示一次，优先使用预览扩展的设置和状态。只有旧 3D 插件时复制设置并沿用原开关。启用后由预览扩展校验并迁移旧全局偏好，已有的插件设置优先。旧 3D 目录保留在磁盘上，不会执行。

### 更新一个插件

在仓库根目录用 PowerShell 7 运行以下命令。每次只选一条，参数使用 `plugins/` 下的目录名。脚本只改本地文件，不提交、不打标签，也不发布。

```powershell
./scripts/bump-plugin.ps1 smart-collections patch -WhatIf
./scripts/bump-plugin.ps1 smart-collections patch
./scripts/bump-plugin.ps1 smart-collections minor -Beta
./scripts/bump-plugin.ps1 smart-collections 1.0.0 -Stable
```

- `patch`、`minor`、`major` 分别递增补丁、次版本和主版本号，低位归零。也可直接给出更高的三段式版本。默认保留 Beta 标记，`-Beta` 添加标记，`-Stable` 移除标记。转正也要升版本。
- 脚本检查并同步 `plugin.json`、`Cargo.toml` 和 `Cargo.lock` 的插件自身版本，不升级依赖。保持插件 ID 不变。新插件按现有目录结构命名，Cargo 包名使用 `velofiles-目录名`。
- 使用扩展 API 判断兼容性。带界面的插件声明 `ui.api`，纯原生插件声明 `extensionApi`。当前值为 `"1.0"`，必须与宿主一致。历史纯原生包未声明 API 时按 1.0 处理，仍需通过沙箱和权限检查。独立发版无需修改宿主版本或 Build。

### 独立发版

新增插件和插件更新都通过 **Release plugin** 单独发布。仅将插件代码合入 `main` 或发布新版 VeloFiles，不会使该插件版本上线。

1. 运行 `cargo test --locked --manifest-path plugins/smart-collections/Cargo.toml` 和相关界面测试。可用 `./scripts/package-plugins.ps1 -Plugin smart-collections -Arch x64 -KeyFile <密钥文件>` 验证单插件打包。默认输出到 `.nsh/plugin-releases/plugin-smart-collections-v版本号/`，不会覆盖全量开发目录。
2. 将改动合入 `main`，在 GitHub Actions 的 **Release plugin** 中选择 **Run workflow**，分支选 `main`，输入 `smart-collections`。也可以执行 `gh workflow run release-plugin.yml --ref main -f plugin=smart-collections`。
3. 主仓库 `shixiaozhong/VeloFiles` 保留源码、签名密钥和构建工作流。工作流验证 Windows x64 和 ARM64 两个签名包，在主仓库保留兼容下载地址，并向 `plugin-registry` 分支追加版本、SHA-256 和下载地址。
4. 工作流将兼容索引的提交 SHA 写入 [VeloFiles-Plugins](https://github.com/shixiaozhong/VeloFiles-Plugins) 的 `registry-source.txt`。该仓库的 **Publish official plugins** 下载原包，上传前后核对 SHA-256，创建如 `plugin-smart-collections-v0.1.1` 的独立 Release，再更新自己的 [市场索引](https://raw.githubusercontent.com/shixiaozhong/VeloFiles-Plugins/plugin-registry/plugins-registry.json)。Beta 包标记为预发布。主仓库工作流会等待新索引包含本次版本。

#### 兼容旧客户端

v0.7.0 和 v0.8.0 只接受主仓库的下载地址，且文件名固定。保留主仓库现有插件 Release 和 `v0.6.0` 的原始附件。后续不同插件的兼容包共用 `v0-plugins.1` 等预发布归档，同一插件再次发版时使用下一份归档，避免覆盖原包。兼容归档不设为 Latest，也不触发主程序发版。新仓库的插件标签指向分发仓库，Release 说明链接到主仓库对应源码。

主程序 **Release** 工作流让 x64 和 ARM64 构建通过 `VELOFILES_PLUGIN_REGISTRY` 内置同一份新市场快照。主程序 Release 附带的 `plugins-registry.json` 继续使用兼容索引，供旧客户端回退。主程序发版不构建插件，也不写入市场索引。

#### 权限与恢复

- 主仓库的 `VELOFILES_PLUGINS_DEPLOY_KEY` 是仅对分发仓库可写的 SSH 部署密钥，只有独立的 `distribute` 作业使用。两个仓库分别用自己的 `GITHUB_TOKEN` 写入本仓库。插件签名和 UI 签名密钥只配置在主仓库。
- 两个仓库的 `plugin-registry` 分支均只包含 `plugins-registry.json`。已有记录不可替换或删除。兼容归档上传中断时，重跑同一提交的 **Release plugin** 会下载并复验已存在的包，补齐缺失的架构。若分发仓库已收到索引提交但发布中断，在该仓库的 `main` 上重新运行 **Publish official plugins**，随后重跑主仓库失败的作业。

### 客户端检查与安装

有已安装插件时，打开设置会在后台检查共享索引。进入插件页也会检查，两处共用同一请求，成功后 15 分钟内不重复自动请求，失败后 1 分钟可重试。手动刷新可立即检查。新市场不可用时依次尝试主仓库兼容索引、主程序最新 Release 的清单和本地开发清单。内置列表和本次会话已获取的可用版本在离线时仍可浏览。

设置导航中的「插件」角标显示尚未查看的可用更新数量。点击带角标的「插件」会打开「已安装」。查看后按插件 ID 和版本在本地记录，同一版本不重复提醒，更新按钮仍然保留。仅在设置搜索中匹配到插件不会清除角标。

客户端按插件 ID 和当前架构选择扩展 API 匹配的最高版本。SemVer 优先级比较忽略构建元数据，Beta 标记不影响排序。正常更新只提示更高版本。旧版脚本和未沙箱化插件仍按迁移流程处理。

用户点击更新后，下载并核对包散列、官方签名、ID、版本和 Beta 标记，再确认权限。安装时宿主复核签名和扩展 API，阻止降级。批准后替换插件目录，保留同一 ID 的偏好和启用状态。客户端不会静默安装。

### 官方插件签名与发版

只有 **Release plugin** 的 x64 和 ARM64 打包步骤从 GitHub Actions 仓库 Secret `VELOFILES_PLUGIN_SIGNING_SEED` 读取插件密钥。打包脚本在运行 Cargo 前清除该环境变量，通过标准输入把种子交给签名工具。每个压缩包都经过安装预检和源码清单比对。合并产物时，`-RegistryOnly` 使用内置公钥重新验证两个架构的所有预期包，拒绝缺包、多余包和未通过验证的包。普通 CI 仅在临时检出目录使用一次性密钥和测试公钥。

包含 UI 的插件还需要设置本地环境变量 `VELOFILES_UI_KEY_FILE` 和 `VELOFILES_UI_CERT_FILE`。工作流分别从 `VELOFILES_UI_KEY_B64` 和 `VELOFILES_UI_CERT_B64` 读取对应文件的 Base64 内容，证书须由 `nsh.json` 的官方扩展根签发。

维护者在可信的 Windows 环境下使用 PowerShell 7。只对已审查的代码使用正式密钥。

1. 首次部署时运行 `./scripts/setup-plugin-signing.ps1`。脚本输出公钥，将种子用当前 Windows 账户的 DPAPI 加密保存至 `%LOCALAPPDATA%\VeloFiles\Signing\official-ed25519.dpapi`。再次运行会复用现有文件。可用 `-KeyPath` 指定仓库外的新路径。
2. 核对公钥并将其加入 `official-keys.json` 的公钥数组。运行 `./scripts/setup-plugin-signing.ps1 -UploadToGitHub` 配置 `shixiaozhong/VeloFiles` 的仓库 Secret。脚本拒绝未固定的公钥或覆盖已有 Secret。GitHub 无法读回种子，DPAPI 文件依赖本机账户，请独立保管安全备份。
3. 本机打包时传入 `-KeyFile` 或设置 `VELOFILES_PLUGIN_KEY_FILE`，支持上述 DPAPI 文件或仓库外的 Base64 编码 32 字节种子文件。无密钥的开发者可以使用匹配版本的已签名发布包，将其放入 `.nsh/plugins/` 后运行插件测试。
4. 轮换时先让应用同时信任新旧公钥，再切换发布密钥、更新插件，最后通过应用更新撤销旧公钥。

## Windows AppContainer 沙箱

一个进程使用一个临时配置文件，包括可复用工作进程和常驻服务。工作进程只使用受控管道、显式传递的句柄和精简的环境变量。启动失败直接报错。安装、扫描、执行都要求已签名清单中的沙箱策略与调用入口匹配。旧版无策略包仅用于迁移提示。

### 只读动作

文件哈希插件在 capabilities 中选择 selected-files-v1 并声明 fs:read-selected。插件只接收所选文件的只读句柄。

宿主将最多 1024 个所选文件以只读句柄传入挂起的子进程，并使用 `--selected-files-v1` 启动。请求的 `entries[].path` 为 `handle-<十进制句柄>`，路径列表和当前目录被清空。插件按条目消费句柄。启动失败直接返回错误，禁止回退到普通原生进程。该模式不支持预览、Git 常驻服务或文件写入。

### 元数据动作沙箱

批量编号、路径复制、壁纸和目录树使用 `metadata-v1`。每次调用在新的 Windows AppContainer 中执行，宿主不传入任何文件句柄，隔离失败时停止执行。路径复制需要选中项路径。其余三个插件接收名称、类型和必要的目录元数据。目录树最多 8 层、1200 项，跳过重解析点。壁纸轮换只检查所选目录的直接子项。

批量编号的原生进程只返回前缀。扩展校验前缀后提交批量改名计划，主程序负责同目录双阶段改名、标签同步和撤销重做。壁纸扩展根据原选区和返回模式更新自身设置。路径复制和目录树的文本由主程序核对剪贴板权限后写入。

动作清单的 `input` 指定 `names`、`paths`、`children` 或 `tree`。`settingKeys` 选择传给动作的配置。`effect` 指定宿主可以应用的结果，例如 `prefix-names`、`wallpaper` 和 `organize`。未声明的动作不能请求元数据。

### 可复用工作进程

- preview-v1 只接收当前文件的只读句柄。关联资源通过 previewers[].resources 声明，例如 OBJ 可请求相对路径的 MTL。宿主限制在当前文件所在目录及子目录，拒绝绝对路径、向上跳转和解析后越界的路径。最多允许 64 次关联资源请求。
- transform-v1 每个选中项获得只读输入句柄和只写临时输出句柄。插件回复输入序号、输出扩展名与后缀。宿主校验 outputExtensions 和 outputSuffixes，按 outputFolder 在原目录或指定子目录另存新文件，遇到重名自动编号。单个输出最多 512 MiB。

### 常驻服务与访问范围

`sdk/rust/plugin-io` 通过独立的双向管道处理资源请求。只有来自应用的服务请求能授权访问。插件提交的路径不能自行扩大范围。查询、监听、执行命令和传递句柄相互独立。

- `directory-query-v1` 和 `directory-plan-v1` 仅获取本次查询的目录元数据，按查询 ID、根目录和递归深度校验，每页最多 512 项。查询完成、取消或到期后撤销授权。智能整理需要检查文件占用时由宿主完成，再把布尔值交给插件。插件负责条件匹配和分组，宿主执行实际文件变更。
- workspace-tool-v1 提供受限的工具探测、固定参数查询、元数据指纹和目录监听。工具运行在沙箱外，仅限由官方签名的清单声明。工作进程只能对已授权工作区发起查询，不能自行传入命令或参数。

## 一、插件目录与打包格式 (`.vfplugin`)

每个插件包含一个根目录 `plugin.json` 与入口文件（如 `my-plugin.exe`）：

- **分发打包**：使用 `scripts/package-plugins.ps1` 生成带 `plugin.sig` 的 `.vfplugin` 包。开发和自动化测试也需要与当前构建的内置公钥匹配的签名包，详见上文「官方插件签名与发版」。
- **安装入口**：从「设置 → 插件 → 浏览插件」或快速预览推荐卡片安装。设置中也可以安装经官方签名的本地 .vfplugin 包。
- **安装位置**：Windows 默认插件目录为 `%APPDATA%\io.github.shixiaozhong.velofiles\plugins\`。每个插件有独立的 ID 子目录。

---

## 二、`plugin.json` 清单规范

```json
{
  "schemaVersion": 1,
  "id": "official.my-plugin",
  "extensionApi": "1.0",
  "name": "My Plugin",
  "nameZh": "我的自定义插件",
  "version": "1.0.0",
  "author": "VeloFiles",
  "official": true,
  "sandbox": "metadata-v1",
  "description": "Short English summary.",
  "descriptionZh": "插件中文说明。",
  "icon": "puzzle",
  "category": "files",
  "tags": ["rename", "batch"],
  "runtime": "sidecar",
  "entry": "velofiles-my-plugin.exe",
  "permissions": ["fs:write"],
  "contributes": {
    "actions": [
      {
        "id": "run-task",
        "input": "names",
        "settingKeys": ["prefix"],
        "effect": "prefix-names",
        "title": "Run Custom Action",
        "titleZh": "执行自定义动作",
        "icon": "zap",
        "contexts": ["file", "dir"],
        "selection": "any",
        "extensions": ["*"]
      }
    ],
    "settings": [
      {
        "key": "prefix",
        "type": "string",
        "title": "Filename prefix",
        "titleZh": "文件名前缀",
        "default": "demo_"
      }
    ]
  }
}
```

### 测试版标识 (`beta`)

在 `plugin.json` 顶层添加 `"beta": true` 即可显示 Beta 徽标。省略该字段或设为 `false` 时不显示。用户可以在「浏览插件」中搜索 `Beta` 或「测试版」。

浏览列表和详情显示可下载版本的标记。安装确认和已安装列表显示签名包中记录的标记。该字段不影响版本号或更新判断。已发布的插件切换标记时，应递增版本号并重新打包签名。

### 分类声明 (`category`)
官方插件支持以下标准分类：`"preview"`（文件预览）、`"files"`（文件效率）、`"media"`（媒体与图像）、`"developer"`（开发者）、`"automation"`（自动化）。官方清单必须填写分类。

### 权限声明 (`permissions`)
- `"fs:read-selected"` 允许只读动作通过宿主获取选中文件的只读句柄。
- `"clipboard:read"` 允许剪贴板动作接收文本，`"clipboard:write"` 允许请求主程序写入剪贴板。
- fs:read 和 fs:write 描述由宿主授予的读取与写入能力。tool:query 允许通过宿主运行清单中固定的工作区工具。

## 三、独立二进制插件协议 (`runtime: "sidecar"`)

单次动作使用以下协议。宿主无窗口启动 `entry`，写入 UTF-8 JSON，关闭标准输入，读取标准输出并检查退出码。

### 工作进程复用协议

在 `plugin.json` 顶层声明 `"workerProtocol": "framed-v1"`。只有收到命令行参数 `--velofiles-worker-v1` 时才进入循环，宿主根据沙箱策略选择协议。

输入、输出各使用一个 12 字节帧头，前 8 字节为从 1 开始逐次递增的无符号请求编号，后 4 字节为负载字节数，均采用小端序。回复必须回传相同的编号。请求最大 32 MiB。读取完整负载后处理请求并立即刷新输出流。负载沿用下文的 JSON 或 3D 模型二进制格式。不要向标准输出写入日志。

### 复现性能测试

在仓库根目录执行以下命令。基准对同一组发布版二进制程序分别启动新沙箱和复用同一沙箱，按两种顺序各测一次。每轮单独记录首次调用，然后统计连续 100 次调用。预览读取两行 JSONL，图片动作将项目图标的临时副本转换为 WebP。基准逐次核对返回内容及转换文件，计时覆盖进程管理、IPC 和插件执行，不含 UI 渲染。

```powershell
./scripts/package-plugins.ps1 -KeyFile "$env:LOCALAPPDATA\VeloFiles\Signing\official-ed25519.dpapi"
$target = (rustc -vV | Select-String '^host: ').Line.Substring(6)
$preview = ".nsh/native/$target/release/velofiles-file-preview-pack.exe"
$image = ".nsh/native/$target/release/velofiles-image-tools.exe"
cargo run --release --manifest-path ext/plugin-host/Cargo.toml --example worker_bench -- $preview $image
```

### 1. 预览请求 (`stdin`)
```json
{
  "op": "preview",
  "previewerId": "model3d",
  "path": "F:\\models\\part.stl",
  "extension": "stl",
  "maxBytes": 524288,
  "maxTris": 280000,
  "settings": { "detail": "balanced" },
  "locale": "zh-CN"
}
```

#### 内置表格预览

主程序统一解析本地和压缩包内的 CSV、TSV。每次快速预览最多读取 4 MiB，显示前 48 列。用户可在「设置 → 文件预览」选择 100、250（默认）、500 或 1000 行，表头不计入行数。旧插件对这两种格式的声明会被忽略。文件预览扩展的表格行数设置仅适用于 XLSX、JSONL 和 NDJSON。

#### 自动加载网格缩略图和详情图

原生 `preview-v1` 预览器可以在 `contributes.previewers` 中逐项声明两种可选能力。两项默认都关闭，已有插件只会收到原有的预览请求。

```json
{
  "id": "photo",
  "extensions": ["photo"],
  "thumbnail": true,
  "detailsImage": true
}
```

| 清单字段 | 调用时机 | 请求 | 返回的 data URI 长度上限 |
| --- | --- | --- | --- |
| `thumbnail` | 网格可见项和滚动预取 | `op: "thumbnail"`，`maxEdge: 256` | 512 KiB |
| `detailsImage` | 右侧详情面板选中文件 | `op: "preview"`，`maxEdge: 512` | 2 MiB |

两种请求都传递 `previewerId`、插件设置、语言和只读文件句柄。`maxBytes` 给出上表的长度限制。请按 `maxEdge` 缩放并返回 `{"ok":true,"kind":"image","fileUrl":"data:image/jpeg;base64,..."}`，也可使用 PNG。自动加载只接受内嵌图片，出错时沿用内置预览或文件图标。详情面板不会将缩放后的尺寸当作原文件尺寸。

宿主沿用快速预览的扩展名和优先级选择。目录不触发自动请求。已匹配的 UI 预览器自行控制详情面板及其开关。缩略图和详情图的缓存独立于快速预览，禁用或卸载插件时清理。

本地网格中的插件缩略图加载完成后，如果快速预览返回图片，打开和关闭时会复用普通图片的缩放动画。缩略图不可见或系统启用了减少动态效果时，跳过缩放。

发布前先确认目标宿主已支持这两个字段。旧宿主使用封闭的清单校验，会拒绝含未知字段的插件包。

#### 压缩包内部文件

空格预览和右侧详情面板按所选条目的扩展名匹配预览器。宿主负责解密，将单个条目流式写入独立的临时目录，最多写入 512 MiB。插件仍通过 `preview-v1` 获得只读句柄，密码不会传给插件。请求结束时清理临时目录。插件应返回可独立显示的结果，例如内嵌图片。需要同目录外部资源的模型可能缺少材质或几何数据。

压缩包内不批量生成插件缩略图，也不预读相邻条目。条目的插件结果不写入本地文件的预览缓存。遇到密码错误时，快速预览会提示解锁。插件无法处理时优先展示可用的内置预览。

### 2. 标准 JSON 预览响应 (`stdout`)
- Markdown / 代码 / 文本：`{ "ok": true, "kind": "markdown", "content": "# Hello" }`
- 表格：`{ "ok": true, "kind": "table", "headers": ["A", "B"], "rows": [["1", "2"]] }`
- 键值表：`{ "ok": true, "kind": "kv", "title": "Info", "items": [{ "label": "Format", "value": "STEP" }] }`
- 图片：`{ "ok": true, "kind": "image", "fileUrl": "file:///C:/temp/preview.png" }`
- 错误：`{ "ok": false, "error": "Unsupported file version" }`

### 3. 高性能 GPU 3D 网格响应 (`kind: "mesh3d"`)
第一行输出单行 JSON 元数据（以 `\n` 结尾），紧接着直接输出 `vertexByteLen` 字节的紧凑二进制三角形顶点流（每个顶点 12 字节小端序：`[ix: i16, iy: i16, iz: i16, pad: i16, r: u8, g: u8, b: u8, a: u8]`，其中 `a = 255` 表示使用模型自带材质颜色，`a = 0` 表示跟随宿主视口配色；每 3 个顶点构成 1 个三角形）：

```text
{"ok":true,"kind":"mesh3d","vertexByteLen":36000,"model":{"format":"STL","triangleCount":1000,"vertexCount":3000,"objectCount":1,"sizeX":40.0,"sizeY":30.0,"sizeZ":20.0,"heightYup":20.0,"quantScale":20.0,"unit":"mm","generator":"","thumbnailUrl":"","decimated":false,"renderedTriangles":1000,"radius":26.9}}\n<raw binary vertex bytes>
```

宿主在 Rust 层直接从管道将顶点流送入 `nsh-gpu` 4x MSAA 硬件加速 3D 视口渲染，见官方插件实现 [`plugins/file-preview-pack/`](../plugins/file-preview-pack/src/main.rs)。

## 智能合集与虚拟目录

在「设置 → 插件 → 浏览插件 → 文件效率」中安装智能合集。侧边栏的「合集」选项卡可打开预设或新建规则。在普通文件夹中输入筛选词后，也可将当前筛选保存为合集。停用插件会停止服务并关闭合集视图，已保存的规则保留在本机。

`official.smart-collections` 是首个虚拟目录提供者。扩展通过 SDK 注册 `smart://<collection-id>` 视图。启用后，提供程序校验官方身份、读取权限和清单中的协议。宿主将目录请求分发给活动的提供程序。

```json
{
  "contributes": {
    "virtualFolders": [{ "scheme": "smart", "protocol": "collections-v1" }]
  }
}
```

宿主管理规则、标签页、前台目录监听和结果展示。插件通过 NDJSON 接收请求。每个请求返回一行 JSON，错误使用 `error` 字段。

| 操作 | 请求与响应 |
| --- | --- |
| `validate` | 输入正则 `pattern` 和 `sensitive`，返回错误说明或 `error: null`。 |
| `start` | 宿主分配不重复的 `id` 并传入 `query`。插件回显该编号，重启后拒绝旧任务的轮询。查询包含目录、递归深度、隐藏项选项、匹配模式、条件和结果上限。只有按标签查询时才附带范围内的标签记录。 |
| `cancel` | 停止指定任务并释放结果。若仍在等待磁盘响应，返回 `pending: true`。 |
| `poll` | 输入任务 `id`，扫描中返回 `pending: true`，完成后按页返回 `entries`、`more`、`scannedCount`、`elapsedMs`、`missingRoots` 和 `truncated`。每页最多 512 项，最后一页读完后任务释放。 |

每个插件最多并发执行 4 个扫描，其余查询排队。宿主在 120 秒后取消超时查询。若扫描无法响应取消，宿主会停止该插件的服务，当前进程中的其他请求也会结束。

编辑智能合集或自动整理规则的文件大小条件时，清空数值会保留当前选择的单位。

宿主每次查询最多展示 2,000 项。共享 Rust 库见 [smart-rules-core](../shared/rules/native/src/lib.rs)，分页与异步查询协议见 [service.rs](../shared/rules/native/src/service.rs)。智能合集在 AppContainer 内运行，通过宿主查询目录和元数据。

按[本地验证](EXTENSIONS.md)生成测试包后，运行 `./tests/integration.ps1 -SignedStage .nsh/signed -Suite smartCollections`。Rust 单元测试可直接在这两个 crate 中分别运行 `cargo test`。

## 自动整理插件

`official.smart-organize` 支持 Windows x64 和 ARM64，保留 `organize-selected` 右键操作与 `mode` 分组偏好（按类别或扩展名）。旧脚本暂停运行，用户确认迁移后才能使用新版。只有已启用、签名验证通过并声明 `fs:read` 和 `fs:write` 的新版插件才能打开规则功能。

在“设置 → 插件 → 浏览插件 → 自动化 → 自动整理”中管理规则。插件内置五条下载目录预设。拖动调整优先级，每个文件只执行首条适用规则。可以先在预览中取消勾选部分文件，再执行。移动时可以跳过同名文件或保留两份。

- 新文件自动整理默认关闭。需同时打开插件内的总开关与对应规则的监听开关。导入前会检查整批规则中启用的正则表达式。若某条规则的正则表达式无效，导入会显示规则名并保留现有配置。导入成功后需重新开启单条监听。启用条件选择时，至少勾选一项已有条件。已选条件中不能有空白名称、仅含分隔符的扩展名或无效数字。想匹配全部文件时，请明确清空条件列表。
- 监听仅在应用运行时生效。开启或更改规则时建立目录快照，后续按路径和文件标识识别新文件。连续收到同名文件时会分别整理，原地修改文件或撤销整理不会触发重复整理。监听目录暂时不可用或被改名时，会自动重试原路径。重新连接时已有的文件不会被自动整理。支持递归深度、延迟和完成通知。临时下载文件会跳过。文件被其他程序占用时最多再试两次。应用内任务占用源或目标路径时，其他文件继续整理，受影响的文件最多自动重试五次。
- 新文件首次扫描时若尚未达到大小下限，且没有匹配其他规则，监听器会按设置的延迟复查。文件增长后可触发对应的大小规则。连续两次扫描大小不变后停止复查，之后的编辑不再触发整理。扫描途中监听目录被替换时，会丢弃该次结果，重新建立基线。
- 同一目录的多条规则共享一次遍历。自动监听先筛出新增文件，再应用每条规则 2,000 项的限制。单次查询或快照最多返回 10,000 项。扫描不完整时暂停整理，恢复后的首次完整扫描只更新基线。文件夹本身不参与整理。自动整理时，如果个别文件无法按模板生成有效目标路径，会提示并跳过这些文件，其他文件照常处理。
- 预览显示文件相对来源路径，便于区分不同目录的同名文件，并列出每一步的实际目标，包括保留两份时的新名称。执行时沿用预览中的路径和日期。保留两份时会批量检查备用文件名。预览后出现同名文件时停止该文件的后续操作，不覆盖已有文件。
- 执行、回收、撤销和重做前会核对文件标识。按标签筛选时，如果预览后文件标签有变化，将跳过该文件并提示重新预览。同名文件被替换或无法确认身份时会停止对该文件的操作，请重新预览。
- 解压仅写入新目录。目标已存在、同批解压目录冲突或执行前目标被占用时，跳过解压并保留压缩包。
- 同一批次可以复用前一步腾出的路径。如果取消勾选前置文件或前置移动未成功，依赖该路径的文件会在第一步前跳过。撤销或重做中途失败时会记录进度，重试前先校验已完成项和剩余项。撤销只清理本次整理实际创建且标识未变的空目录。用户后来创建的同名目录和重做时复用的目录都会保留。
- 移动、重命名和标签可整批撤销或重做，也可从执行日志回滚。解压和移入回收站只允许手动预览后执行，这两种操作不会随整理批次撤销。多步操作出错时先前成功的步骤可能已生效。
- 批量移入回收站时若部分失败，整理器会核对哪些文件已从原位置移除，清理对应的标签和撤销记录。同批仍在磁盘上的文件可以继续撤销移动或重命名。
- 禁用插件会停止新任务、关闭规则界面并保留规则及历史。正在提交的单步文件操作可能会完成。

两个插件独立打包，各自链接 `smart-rules-core`。服务复用 `validate`、`start`、`poll` 和 `cancel`，整理插件额外支持 `group`（右键分组）和`writable`（检查占用）。整理扩展负责生成预览、维护监听基线和执行撤销后的空目录清理。宿主提供目录通知、路径占用检查、文件操作与历史记录接口。无需安装智能合集。

[插件入口](../plugins/smart-organize/src/main.rs) · [执行与日志](../plugins/smart-organize/ui/tidyRules.ts) · [目录监听](../plugins/smart-organize/ui/tidyWatch.ts)
