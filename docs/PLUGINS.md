# VeloFiles 插件开发协议指南 (Plugin Protocol Guide)

VeloFiles 提供轻量的**双轨插件系统**，插件按需启动。Git 集成使用常驻子进程。脚本、文件预览扩展 1.3.0 和图片工具 1.2.0 支持复用独立子进程。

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
| Git 服务 | 每条请求 5 秒 | 每行 8 MiB |

- 脚本每次调用重新创建 QuickJS 运行时，插件之间不共享进程。预览进程空闲 30 秒后回收，脚本和动作进程空闲 60 秒后回收，每秒检查一次。每个进程最多处理 256 次请求。
- 进程池最多保留 8 个进程，满时先回收最久未用的空闲进程。同一插件最多同时执行两个复用请求，每个进程一次只处理一个。达到并发上限时新请求会收到忙碌错误。
- 一次性调用与复用调用共用 8 个并发名额。每个 Windows 作业对象限制为 32 个进程、1 GiB 提交内存，脚本的 QuickJS 堆另限 32 MiB。超过限制可能导致创建失败、内存分配失败或本次任务中止。
- 超时、管道中断、帧序号或长度错误时，宿主会终止故障进程树。连续 3 次通信失败会暂停该插件的复用请求 30 秒。收到合法响应会清零计数，停用插件会终止其进程并重置计数。Git 服务失败后会清除旧会话并延迟重新探测，重试间隔从 1 秒逐步增加至 30 秒。
- 文件写入可能在插件失败前已生效。宿主不会自动重放失败的动作，也无法保证回滚。二进制插件拥有当前用户的系统权限，请仅安装可信插件。

## 一、插件目录与打包格式 (`.vfplugin`)

每个插件包含一个根目录 `plugin.json` 与入口文件（如 `index.js` 或 `my-plugin.exe`）：

- **本地开发调试**：在 **设置 → 插件** 点击「从文件夹安装…」，直接选中包含 `plugin.json` 的文件夹即可安装。
- **分发打包**：将插件目录内的文件压缩为标准 `.zip` 并改后缀为 `.vfplugin`，用户点击「安装插件包…」即可导入。
- **安装位置**：`%APPDATA%\io.github.shixiaozhong.velofiles\plugins\<plugin-id>\`。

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
- `"fs:read"`：允许读取文件内容与目录列表（`velo.fs.readText`、`velo.fs.listDir`）。
- `"fs:write"`：允许创建、写入、重命名、复制、移动或移入回收站。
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
pwsh -File scripts/package-plugins.ps1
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

宿主在 Rust 层直接从管道将顶点流送入 `nsh-gpu` 4x MSAA 硬件加速 3D 视口渲染，见官方插件实现 [`plugins/model3d-preview/`](../plugins/model3d-preview/src/main.rs)。
