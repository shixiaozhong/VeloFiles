# Windows 外部导航接口

在 **设置 → 常规 → 允许外部应用导航** 中开启。默认关闭。开启后，本机以同一 Windows 用户身份运行的程序可以读取标签页路径并请求导航。只在信任本机应用时开启。关闭开关或退出 VeloFiles 会停止监听。此接口独立于插件 SDK，无需安装 VeloFiles 插件。

## 连接

从目标资源管理器窗口的 HWND 获取进程 ID，连接 `\\.\pipe\VeloFiles.Navigation.v1.<PID>`。每个进程一个管道，使用十进制 PID。客户端应校验管道服务端 PID 与目标进程一致。管道忙时可短暂等待，未开启时不创建管道。

每次连接写入一个 UTF-8 JSON 对象（无 BOM，以 LF 或 CRLF 结束），读一行 JSON 响应后立即关闭。请求含换行最多 64 KiB，响应正文最多 1 MiB。服务端串行处理请求，收到完整请求后有 5 秒处理时间。超时或断线后先查询状态，避免重复打开标签页或窗口。

## 请求

`method` 为必填字段。查询和窗口内导航可以附带 `hwnd`，值为十进制窗口句柄**字符串**。省略时使用最近获得焦点的资源管理器窗口。无效句柄、隐藏窗口、其他进程和快速启动器窗口均返回错误。只在后台运行且未指定窗口时，打开操作可创建首个窗口。

| method | path | 行为 |
| --- | --- | --- |
| `getCurrentFolder` | 省略 | 返回当前标签页活动栏的目录 |
| `getTabs` | 省略 | 按界面顺序返回目标窗口所有标签页的 `id`、`active` 和活动栏 `path` |
| `openFolder` | 目录 | 在当前标签页的活动栏打开 |
| `openNewTab` | 目录 | 在目标窗口新建并激活标签页 |
| `openNewWindow` | 目录 | 新建窗口，不接受 `hwnd` |
| `openFolderAndSelectFile` | 文件或子目录 | 在当前活动栏打开父目录并选中该项 |

传入已有的 Windows 绝对路径，支持盘符和 UNC。请先规整路径，避免相对路径、设备路径、数据流和 `.` 或 `..` 路径段。接口不执行命令、不启动文件。首页、设置、压缩包内部、全局搜索等无普通文件夹的页面返回 `path: null`。标签页 ID 仅在当前会话有效。

```json
{"method":"getTabs","hwnd":"123456"}
{"ok":true,"tabs":[{"id":"tab-1","active":true,"path":"D:\\照片"},{"id":"tab-2","active":false,"path":null}]}
```

```json
{"method":"openFolderAndSelectFile","path":"D:\\照片\\春天.jpg"}
{"ok":true}
```

导航成功表示主程序已接收操作，目录内容随后加载。失败时返回 `{"ok":false,"error":"invalidWindow"}` 等稳定错误码。

| 错误码 | 处理建议 |
| --- | --- |
| `invalidRequest`、`invalidPath`、`notDirectory` | 检查字段、动作及路径类型 |
| `pathUnavailable` | 检查目标是否存在及访问权限 |
| `invalidWindow`、`notReady` | 重新确认目标窗口是否仍存在或等待窗口初始化 |
| `requestTooLarge`、`responseTooLarge` | 检查消息大小 |
| `timeout`、`unavailable`、`internalError` | 检查主程序状态与导航开关 |

## PowerShell 本地验证

打开一个 VeloFiles 窗口，在 PowerShell 中执行以下命令查询其当前文件夹。开发宿主的进程名可能不同，此时将第一行替换成 `$app = Get-Process -Id <PID>`。

```powershell
$app = Get-Process -Name VeloFiles | Where-Object MainWindowHandle | Select-Object -First 1
$pipe = [IO.Pipes.NamedPipeClientStream]::new('.', "VeloFiles.Navigation.v1.$($app.Id)", 'InOut')
try {
    $pipe.Connect(2000)
    $utf8 = [Text.UTF8Encoding]::new($false)
    $writer = [IO.StreamWriter]::new($pipe, $utf8)
    $request = @{ method = 'getCurrentFolder'; hwnd = $app.MainWindowHandle.ToString() }
    $writer.WriteLine(($request | ConvertTo-Json -Compress))
    $writer.Flush()
    $reader = [IO.StreamReader]::new($pipe, $utf8)
    $reader.ReadLine() | ConvertFrom-Json
} finally {
    $pipe.Dispose()
}
```
