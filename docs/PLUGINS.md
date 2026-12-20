# VeloFiles 插件开发协议指南 (Plugin Protocol Guide)

VeloFiles 提供轻量的**双轨插件系统**，插件按需启动。Git 集成和智能合集使用按需启动的常驻子进程。脚本、文件预览扩展 1.3.0 和图片工具 1.2.0 支持复用独立子进程。

1. **`script`（JS 脚本插件）**：免编译，编写单个 `index.js` 即可扩展右键菜单动作、自定义文件预览与设置项。
2. **`sidecar`（独立二进制插件）**：使用 Rust / Go / C++ / C# / Python 等任意语言编译为可执行程序，通过 `stdin/stdout` JSON（及二进制 `mesh3d` 顶点流）与宿主通信，适合 **3D 模型预览**、CAD/RAW 解码等重型扩展。

---

## 运行与故障处理

Windows 发行包在主程序旁附带 `VeloFilesPluginHost.exe`。开发时使用 Rust 1.100 或更高版本，先运行 `cargo build --manifest-path ext/plugin-host/Cargo.toml --bin VeloFilesPluginHost`。宿主缺失时脚本执行会失败，主程序不会自行执行插件代码。

| 调用 | 等待上限 | 响应上限 |
| --- | --- | --- |
| 脚本预览 / 动作 | 15 秒 / 30 秒 | 16 MiB，包含脚本返回值和文件变更记录 |
| 二进制预览 | 20 秒 | 64 MiB，包含模型顶点数据 |
| 二进制动作 | 30 秒 | 4 MiB |
| Git 和智能合集服务 | 每条请求 5 秒 | 每行 8 MiB |

- 脚本每次调用重新创建 QuickJS 运行时，插件之间不共享进程。预览进程空闲 30 秒后回收，脚本和动作进程空闲 60 秒后回收，每秒检查一次。每个进程最多处理 256 次请求。
- 进程池最多保留 8 个进程，满时先回收最久未用的空闲进程。同一插件最多同时执行两个复用请求，每个进程一次只处理一个。达到并发上限时新请求会收到忙碌错误。
- 一次性调用与复用调用共用 8 个并发名额。每个 Windows 作业对象限制为 32 个进程、1 GiB 提交内存，脚本的 QuickJS 堆另限 32 MiB。超过限制可能导致创建失败、内存分配失败或本次任务中止。
- 超时、管道中断、帧序号或长度错误时，宿主会终止故障进程树。连续 3 次通信失败会暂停该插件的复用请求 30 秒。收到合法响应会清零计数，停用插件会终止其进程并重置计数。Git 服务失败后会清除旧会话并延迟重新探测，重试间隔从 1 秒逐步增加至 30 秒。
- 文件写入可能在插件失败前已生效。宿主不会自动重放失败的动作，也无法保证回滚。二进制插件拥有当前用户的系统权限，请仅安装可信插件。

## 运行监控

在「设置 → 插件市场 → 运行监控」查看本次应用会话的数据。打开页面后每两秒采样一次，关闭页面后停止采样。监控不会记录文件路径、请求内容和插件输出。

- 每个插件显示已完成的调用数、复用率、平均耗时、最近 100 次调用的 P95、传输失败数、其中的超时数及熔断次数。传输成功但业务返回错误仍算成功传输。
- 每个进程显示 PID、存活时间、进程工作集，以及 Windows 作业对象的 CPU、峰值提交内存和累计 I/O。I/O 包含管道通信，CPU 从第二次采样开始显示。短任务结束后只保留调用统计。
- 「停止进程」清理空闲工作进程和服务。再次使用时会按需启动。可在「已安装」页面禁用插件。

## 安装审查、签名与发布者

用户通过设置或快速预览发起安装和更新时，宿主先在临时目录校验实际内容。确认后重新提取、核对授权摘要并安装。拒绝时保留原版本。新安装的目录带有宿主生成的 `.vf-approved` 摘要，扫描及启动时重新校验。该文件不可打包。旧版没有摘要的本地插件保留兼容性。拥有用户目录写权限的程序仍可能删除或修改本地记录。

- `plugin.sig` 为可选的 Ed25519 签名信封。签名覆盖按文件名排序的相对路径和 SHA256 清单，包括 `plugin.json`、入口和资源，排除签名本身和本地授权记录。下载包 SHA256 继续独立校验。
- 宿主内置 `ext/plugin-host/trusted-publishers.json`。每个条目使用 `name`、以点结尾的 `namespace` 和 Base64 编码的 32 字节 Ed25519 公钥 `key`。只有绑定 `official.` 的密钥可以签名官方插件。不要把私钥写入仓库。清单中的 `official` 或作者名称不能自行授予认证标识。
- 在线安装仅接受受信任的签名。`official.` 已绑定 VeloFiles 公钥，安装、扫描及执行都要求签名有效。开发自己的未签名插件时请使用未注册的 ID 前缀并通过本地导入安装。
- 未知密钥、签名错误、签名与命名空间不匹配均拒绝安装。已签名版本拒绝未签名覆盖。签名只证明来源和内容完整性，不能取代系统级隔离。

### 早期开发版的插件迁移测试

以下场景仅适用于曾在开发版中安装过未签名官方插件的测试环境。

启动时，宿主将未签名插件的 ID 与已验证的插件分开返回。只有内置目录中已知的旧 ID 会显示更新提示。旧插件不能参与预览、右键动作或后台服务。签名损坏、授权摘要不符的目录也会被阻止，不会作为普通旧版列出。

在「设置 → 插件市场 → 已安装」中选择「更新至签名版」，逐项核对发布者和权限。同版本也可以更新。用户取消或验签失败时保留旧目录和偏好。安装成功后按插件 ID 沿用设置和启用状态。

旧的 `official.model3d-preview` 由 `official.file-preview-pack` 替代。两者并存时只提示一次，优先使用预览扩展的设置和状态。只有旧 3D 插件时复制设置并沿用原开关，已有的全局画质设置优先。旧 3D 目录保留在磁盘上，不会执行。

### 官方插件签名与发版

Release 在 x64 和 ARM64 构建中从 GitHub Actions 仓库 Secret `VELOFILES_PLUGIN_SIGNING_SEED` 读取独立的插件密钥。打包脚本在运行 Cargo 前清除该环境变量，通过标准输入把种子交给签名工具。每个压缩包都经过安装预检和源码清单比对。合并产物时，`-RegistryOnly` 使用内置公钥重新验证两个架构的所有预期包，拒绝缺包、多余包和未通过验证的包。普通 CI 仅在临时检出目录使用一次性密钥和测试公钥。

维护者在可信的 Windows 环境下使用 PowerShell 7。只对已审查的代码使用正式密钥。

1. 首次部署时运行 `./scripts/setup-plugin-signing.ps1`。脚本输出公钥，将种子用当前 Windows 账户的 DPAPI 加密保存至 `%LOCALAPPDATA%\VeloFiles\Signing\official-ed25519.dpapi`。再次运行会复用现有文件。可用 `-KeyPath` 指定仓库外的新路径。
2. 核对公钥并将其加入 `ext/plugin-host/trusted-publishers.json` 的 `official.` 命名空间。运行 `./scripts/setup-plugin-signing.ps1 -UploadToGitHub` 配置 `shixiaozhong/VeloFiles` 的仓库 Secret。脚本拒绝未固定的公钥或覆盖已有 Secret。GitHub 无法读回种子，DPAPI 文件依赖本机账户，请独立保管安全备份。
3. 本机打包时传入 `-KeyFile` 或设置 `VELOFILES_PLUGIN_KEY_FILE`，支持上述 DPAPI 文件或仓库外的 Base64 编码 32 字节种子文件。无密钥的开发者可以使用匹配版本的已签名发布包，将其放入 `.nsh/plugins/` 后运行插件测试。
4. 轮换时先让应用同时信任新旧公钥，再切换发布密钥、更新插件，最后通过应用更新撤销旧公钥。

## Windows 只读动作沙箱

文件哈希插件 1.1.0 使用 `"sandbox": "selected-files-v1"` 并声明 `fs:read-selected`。此模式面向独立、无外部依赖的 Windows 单次原生动作。每次启动新建临时 AppContainer，使用无附加能力的令牌、独立的单进程作业对象、限定的继承句柄和精简环境。宿主仅为工作程序的临时副本授予读取和执行权限，不修改选中文件的 ACL。

宿主将最多 1024 个所选文件以只读句柄传入挂起的子进程，并使用 `--selected-files-v1` 启动。请求的 `entries[].path` 为 `handle-<十进制句柄>`，路径列表和当前目录被清空。插件按条目消费句柄。启动失败直接返回错误，禁止回退到普通原生进程。该模式不支持预览、Git 常驻服务或文件写入。其他普通原生插件仍以当前用户权限运行。

## 一、插件目录与打包格式 (`.vfplugin`)

每个插件包含一个根目录 `plugin.json` 与入口文件（如 `index.js` 或 `my-plugin.exe`）：

- **本地开发调试**：在「设置 → 插件市场 → 本地导入」选择「从本地文件夹安装…」，选中包含 `plugin.json` 的目录。
- **分发打包**：将插件目录内的文件压缩为标准 `.zip` 并改后缀为 `.vfplugin`，在「本地导入」中选择「安装 .vfplugin 插件包…」。
- **安装位置**：在「本地导入」中选择「打开插件目录」，VeloFiles 会在新标签页中打开 `%APPDATA%\io.github.shixiaozhong.velofiles\plugins\`。每个插件有独立的 ID 子目录。

---

## 二、`plugin.json` 清单规范

```json
{
  "schemaVersion": 1,
  "id": "author.my-plugin",
  "name": "My Plugin",
  "nameZh": "我的自定义插件",
  "version": "1.0.0",
  "author": "Your Name",
  "description": "Short English summary.",
  "descriptionZh": "插件中文说明。",
  "icon": "puzzle",
  "category": "files",
  "tags": ["rename", "batch"],
  "runtime": "script",
  "entry": "index.js",
  "permissions": ["fs:read", "fs:write"],
  "contributes": {
    "previewers": [
      {
        "id": "custom-preview",
        "extensions": ["myext", "spec"],
        "priority": 50
      }
    ],
    "actions": [
      {
        "id": "run-task",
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

### 分类声明 (`category`)
插件市场支持以下标准分类：`"preview"`（文件预览）、`"files"`（文件效率）、`"media"`（媒体与图像）、`"developer"`（开发者）、`"automation"`（自动化）。未填写时宿主会自动根据 `contributes` 与 `tags` 推断。

### 权限声明 (`permissions`)
- `"fs:read-selected"` 允许脚本读取本次调用选中的文件，无法据此列出目录。
- `"clipboard:read"` 允许原生剪贴板动作接收剪贴板文本，`"clipboard:write"` 允许请求宿主写入文本。
- `"fs:delete"` 允许脚本调用移入回收站接口。
- `"fs:read"`：允许读取文件内容与目录列表（`velo.fs.readText`、`velo.fs.listDir`）。
- `"fs:write"`：允许创建、写入、重命名、复制或移动。
- `"shell:exec"`：标记插件会执行外部子进程。

---

## 三、JS 脚本插件协议 (`runtime: "script"`)

在 `entry`（如 `index.js`）中通过 `exports.preview` 和 `exports.actions` 导出处理函数：

```js
// 1. 自定义文件预览（空格快速预览 Quick Look）
exports.preview = async function (ctx, velo) {
  // ctx: { previewerId, path, name, extension, size, maxBytes, settings, locale }
  const text = await velo.fs.readText(ctx.path, 32768);
  return {
    kind: "kv", // 支持 "markdown" | "code" | "text" | "table" | "kv" | "image"
    title: "文件摘要",
    items: [
      { label: "文件名", value: ctx.name },
      { label: "字符数", value: String(text.length) },
    ],
  };
};

// 2. 右键菜单动作
exports.actions = {
  "run-task": async function (ctx, velo) {
    // ctx: { actionId, paths, entries, currentDir, contextKind, settings, locale }
    const prefix = String(velo.settings.get("prefix") || "demo_");
    for (const item of ctx.entries) {
      await velo.fs.rename(item.path, prefix + item.name);
    }
    return { refresh: true, message: "处理完成" };
  },
};
```

### 宿主 `velo` SDK
- `velo.settings.get(key)` / `velo.settings.all()`
- `velo.ui.notify(message, isError?)`
- `velo.clipboard.writeText(text)`
- `velo.fs.readText(path, maxBytes?)`、`velo.fs.listDir(dirPath)`（需 `"fs:read"`）
- `velo.fs.writeText(path, content)`、`velo.fs.createFile(dir, name)`、`velo.fs.createDir(dir, name)`、`velo.fs.rename(path, newName)`、`velo.fs.copy(paths, destDir)`、`velo.fs.move(paths, destDir)`、`velo.fs.trash(paths)`（需 `"fs:write"`）

---

## 四、独立二进制插件协议 (`runtime: "sidecar"`)

默认保持单次调用协议。宿主无窗口启动 `entry`，写入 UTF-8 JSON，关闭标准输入，读取标准输出并检查退出码。未声明协议的插件无需改动。

### 可选的进程复用协议

在 `plugin.json` 顶层声明 `"workerProtocol": "framed-v1"`。只有收到命令行参数 `--velofiles-worker-v1` 时才进入循环，否则仍按单次调用处理，兼容旧版应用。

输入、输出各使用一个 12 字节帧头，前 8 字节为从 1 开始逐次递增的无符号请求编号，后 4 字节为负载字节数，均采用小端序。回复必须回传相同的编号。请求最大 32 MiB。读取完整负载后处理请求并立即刷新输出流。负载沿用下文的 JSON 或 3D 模型二进制格式。不要向标准输出写入日志。

### 复现性能测试

在仓库根目录执行以下命令。基准对同一组发布版二进制程序分别运行单次和复用协议，按两种顺序各测一次。每轮单独记录首次调用，然后统计连续 100 次调用。脚本使用空选区，预览读取两行 JSONL，图片动作将项目图标的临时副本转换为 WebP。基准逐次核对返回内容及转换文件，计时覆盖进程管理、IPC 和插件执行，不含 UI 渲染。

```powershell
cargo build --release --manifest-path ext/plugin-host/Cargo.toml --bin VeloFilesPluginHost
./scripts/package-plugins.ps1 -KeyFile "$env:LOCALAPPDATA\VeloFiles\Signing\official-ed25519.dpapi"
cargo run --release --manifest-path ext/plugin-host/Cargo.toml --example worker_bench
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

在「设置 → 插件市场 → 文件效率」中安装智能合集。侧边栏的「合集」选项卡可打开预设或新建规则。在普通文件夹中输入筛选词后，也可将当前筛选保存为合集。停用插件会停止服务并关闭合集视图，已保存的规则保留在本机。

`official.smart-collections` 是首个虚拟目录提供者。宿主只为已启用、签名通过验证、声明了 `fs:read` 且 ID 对应的官方 Sidecar 注册内置视图。当前只接入 `smart://<collection-id>`，第三方插件不能自行注册任意 URI 或注入 UI。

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

宿主每次查询最多展示 2,000 项。共享 Rust 库见 [smart-rules-core](../ext/smart-rules-core/src/lib.rs)，分页与异步查询协议见 [service.rs](../ext/smart-rules-core/src/service.rs)。查询引擎只读取目录和元数据，普通 Sidecar 仍具有当前用户的系统权限。

验证时先按上文为测试环境构建签名插件包，再运行 `nsh test src/store/smartCollections.test.tsx` 和 `nsh test tests/smartCollections.test.tsx`。Rust 单元测试可直接在这两个 crate 中分别运行 `cargo test`。

## 自动整理插件

`official.smart-organize` 2.0 将原脚本升级为 Windows x64 和 ARM64 的官方 Sidecar。保留 `organize-selected` 右键操作与 `mode` 分组偏好（按类别或扩展名）。旧脚本仍走原有脚本执行路径。只有已启用、签名验证通过并声明 `fs:read` 和 `fs:write` 的新版插件才能打开规则功能。

在“设置 → 插件市场 → 自动化 → 自动整理”中管理规则。插件内置五条下载目录预设。拖动调整优先级，每个文件只执行首条适用规则。可以先在预览中取消勾选部分文件，再执行。移动时可以跳过同名文件或保留两份。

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

两个插件独立打包，各自链接 `smart-rules-core`。服务复用 `validate`、`start`、`poll` 和 `cancel`，整理插件额外支持 `group`（右键分组）和`writable`（检查占用）。宿主负责生成预览、监听、路径占用检查、文件操作及撤销时的空目录清理。无需安装智能合集。

[插件入口](../plugins/smart-organize/src/main.rs) · [执行与日志](../src/store/tidyRules.ts) · [目录监听](../src/store/tidyWatch.ts)
