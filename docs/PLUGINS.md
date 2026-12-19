# VeloFiles 插件开发协议指南 (Plugin Protocol Guide)

VeloFiles 提供轻量的**双轨插件系统**，所有插件按需唤醒（启动时仅扫描 `plugin.json`，不常驻内存）：

1. **`script`（JS 脚本插件）**：免编译，编写单个 `index.js` 即可扩展右键菜单动作、自定义文件预览与设置项。
2. **`sidecar`（独立二进制插件）**：使用 Rust / Go / C++ / C# / Python 等任意语言编译为可执行程序，通过 `stdin/stdout` JSON（及零拷贝 `mesh3d` 顶点流）与宿主通信，适合 **3D 模型预览**、CAD/RAW 解码等重型扩展。

---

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

宿主按需无窗口启动 `entry` 可执行文件，向 `stdin` 写入单条 UTF-8 JSON 请求，并从 `stdout` 读取响应（带超时保护，执行完毕即退出，0 常驻内存）。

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
