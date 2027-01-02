# VeloFiles 开发指南

[返回项目首页](../README.zh-CN.md) · [English](DEVELOPMENT.md) · [插件开发协议](PLUGINS.md) · [外部导航接口](EXTERNAL_NAVIGATION.md)

以下命令均在仓库根目录执行。

## 环境要求
- **Windows 10 / 11（x64 或 ARM64）**
- **Rust 1.100+ 工具链**（`rustup` / `cargo`，MSVC 目标）
- **NSH CLI**（`nsh 0.12.0+`）：
  ```powershell
  irm https://nsh.dev/install.ps1 | iex
  ```
- *（可选）* **Inno Setup 6**（`iscc`），用于生成 `.exe` 安装包

## 编译与运行

```powershell

# 1. 编译随安装包分发的全盘索引服务
cargo build --release --manifest-path ext/quick-search/Cargo.toml --bin VeloFilesIndexService

# 2. 对 Rust 扩展与 TSX 代码进行类型检查
nsh check

# 3. 打包桌面应用
nsh build

# 4. 启动 VeloFiles
nsh run
```

### 索引服务的安装与运行

`scripts/package-windows.ps1` 将 `scripts/index-service.iss` 写入 Inno Setup。安装文件就位后调用随包助手，覆盖安装复用备份、启动校验和回滚流程。卸载时助手会核对当前安装路径的归属，避免旧副本卸载已由新路径接管的服务。已提权时直接执行，交互安装时按需请求 UAC。未提权的静默安装或卸载跳过机器服务操作，管理员部署应从已提权环境启动。拒绝提权后可以继续使用本地能力。

安装程序记录当前账号的安装目录和本次尝试的服务发布标识（`service-<版本>/<构建序号>`）。整包 ZIP 更新后，首次需要索引时检查已托管的服务，只在确实需要更新时尝试一次。发布标识用于防止重复弹窗，升级顺序由服务版本和构建序号决定。独立解压的便携版和开发宿主不会自动安装。两者手动接管服务成功后会清除旧安装归属，提交归属失败时回滚服务文件。自动更新会在提权前和取得安装锁后分别核对服务助手路径。卸载旧副本时，只有路径匹配才会移除服务。设置中的「索引状态」提供修复、重建与清理磁盘快照。清理不会删除用户文件，运行中的索引可在后续更新时重新生成快照。

偏好加载完成后，默认启动内置搜索。旧版明确保存过 `quickSearchEnabled: false` 的用户保留原选择，直至在设置里主动启用内置搜索。其余配置下次保存时省略旧字段。下表描述内部会话模式。

| 全盘搜索 | 自动计算大小 | 后台工作 |
| --- | --- | --- |
| 关 | 关 | 释放当前客户端的索引需求，最后一个客户端释放后进入待机 |
| 开 | 关 | 搜索名称索引及实时变更 |
| 关 | 开 | 只打开可用的卷日志，按需创建目录合计，不建立名称表或应用列表 |
| 开 | 开 | 共用卷状态；冷启动搜索独立建立名称索引，文件夹大小按需恢复或另行并行遍历 |

命名管道按客户端进程合并需求，约每 6 秒更新，超过 20 秒无心跳后过期。服务不可用时，管理员进程可使用本地卷接口，普通进程回退到用户目录搜索和递归统计。旧版服务不支持仅统计模式时，不为其唤醒全盘搜索。

搜索使用 `search_session` 和 `visible_search`，仅连接声明 `filtered_search` 的搜索服务。旧客户端接入新版服务也会经过同一检查。管道线程模拟调用者身份，通过相对父目录句柄逐级检查目录列举权限和文件读取权限，跳过重解析点和打开失败的路径。目录句柄仅在本批中复用。若高排名结果无权读取，就扩大候选范围，最多检查 4,096 个候选，时间预算为 4 秒，权限受限时可能返回较少的结果。

服务进入错误状态后，在仍有需求时每 30 秒最多重试一次。单个 NTFS 或 ReFS 卷扫描失败时独立重试，间隔从 2 秒逐步延长至 60 秒。恢复线程在共享写锁外回放最后一段日志。若发布期间又收到 ReFS 变更通知，后台会从上次游标继续追平。恢复完成后自动刷新当前搜索。重新连接期间客户端会保留可用的本地索引，等服务就绪再切换。沿用会话测试的 ReFS 临时目录设置，以管理员身份运行以下隔离测试，验证临时样本的访问权限、重新连接与失败恢复。

```powershell
cargo test --release --locked --offline --manifest-path ext/quick-search/Cargo.toml --features service-tests --bin VeloFilesIndexService service_app::maintenance_tests::access::live_access -- --exact --ignored --nocapture
```

`tests/windows-index-installer.ps1` 用 ISCC 编译钩子，并在隔离副本中用日志代替提权助手，验证安装、覆盖升级和卸载。真实卷验收需要管理员权限、NTFS 临时目录以及指向现有可写 ReFS 目录的 `VELOFILES_REFS_TEST_DIR`。测试使用临时文件和独立管道，不安装系统服务。

```powershell
cargo test --release --locked --offline --manifest-path ext/quick-search/Cargo.toml --features service-tests --bin VeloFilesIndexService service_app::maintenance_tests::sessions::live_modes -- --exact --ignored --nocapture
```

### 索引服务版本和升级

客户端、服务和安装程序共用 [service-release.txt](../ext/quick-search/service-release.txt)。先比较语义版本，再比较服务独立的构建序号。例如旧版 `1.0.0` 没有报告序号，按 0 处理，可升级到 `1.0.0/1`。已连接的服务未提供有效版本时，客户端比较文件内容。仅在正式发布需要替换服务的改动时递增服务构建序号，并从同一份源码重新构建服务和应用。重新编译或只修改应用版本时保留原序号。

安装助手核对管道握手后，将发布标识写入已安装服务旁的 `VeloFilesIndexService.release`，服务停止时也可据此阻止降级。没有该文件的旧安装依赖运行中的服务报告版本。回滚会恢复原标识。

升级会先备份旧文件，保留 Windows 服务注册，并检查新进程是否运行且通过命名管道报告了预期版本和构建序号。索引构建可以稍后完成。升级失败时会尝试恢复原文件和运行状态。运行 `cargo test --manifest-path ext/quick-search/Cargo.toml --features service-tests` 和 `nsh test tests/indexService.test.tsx` 可使用临时文件和模拟服务验证这些流程，无需安装系统服务。

### 索引诊断

仅开启自动计算文件夹大小时，目录变更通知也会触发刷新。前台每 3 秒轮询一次，补查遗漏的变更。主程序在 `%LOCALAPPDATA%\VeloFiles\logs\velofiles.log` 中记录文件夹大小索引命中情况和安排的递归扫描数，同一盘符和结果类型每 30 秒最多记录一次。

在执行索引的账号（服务通常为 LocalSystem）下查看 `%LOCALAPPDATA%\VeloFiles\logs\index.log`。日志包含 Unix 毫秒时间戳、服务发布标识、盘符、快照恢复结果、建表耗时和 USN 恢复进度，省略文件名和完整路径。日志达到 512 KiB 时轮转，保留一份备份。启用 `service-tests` 时改为输出到标准错误流。

### 从 NSH 0.11.1 升级已有工作区

如果生成的宿主因两份 `nsh-core` 出现 Rust 类型不匹配，请检查 `.nsh/rust/Cargo.lock`。仅当其中同时存在 0.11.1 和 0.12.0 时，执行以下命令统一版本。此操作只更新本地宿主锁文件，保留编译缓存。

```powershell
cargo update --manifest-path .nsh/rust/Cargo.toml -p nsh-core@0.11.1 --precise 0.12.0
nsh check
```

## 窗口状态与文件任务调度

- `src/store/prefs.ts` 和 `src/store/tabsFactory.ts` 保留原有接口。偏好设置和持久化逻辑放在 `preferences/`，每个窗口从 `tabs/` 组合独立的导航、选择、列表和搜索状态。
- `ext/explorer-fs/src/transfer.rs` 管理任务句柄和进度，`transfer/` 下的模块分别负责目标规划、数据复制和任务执行。
- 需要退出确认的操作用 `beginOperation`，可直接丢弃的后台工作用 `registerTask`。收到结果后调用 `finish`，放弃任务时调用 `dispose`。请求取消后仍可能收到部分结果。文件操作复用 `runFileJob`，按通道替换的扫描复用 `createJobChannels`。
- 窗口底部的任务条显示文件操作进度，支持取消排队、暂停和恢复传输。文件操作成功或取消后，进度条立即消失，结果由右下角弹窗提示。失败记录可展开查看，保留到手动清除或退出应用。关闭原窗口时，任务会转到剩余的主窗口。Git 状态查询、自动统计文件夹大小、搜索索引和应用更新不出现在任务条中。
- 所有窗口共用一个队列。在「设置 → 文件与文件夹」中调整并发上限（1–6，默认 3）。前台操作优先，其次是磁盘和重复文件扫描，最后是后台维护。同级按入队顺序执行。上限大于 1 时为前台预留一个名额。暂停仍占用名额，调低上限不会中断正在执行的任务。
- 同一实例的所有窗口共享路径占用信息。复制任务可以同时读取同一来源。涉及写入时，若路径与其他任务的路径相同或有父子关系，会立即拦截并提示，需在任务结束后手动重试。等待、暂停和取消过程中仍保留占用。整包直接解压到现有目录时会保护整个目标目录。跨盘移动在清理前核对文件标识、大小和修改时间，只删除本次已复制的条目。
- 复制时保留符号链接和 Windows 目录联接，包括目标已失效的链接，不复制链接指向的内容。相对链接会从新位置解析。无法创建链接时可跳过或取消。复制到新目录时可单独跳过失败的链接，跨盘移动或覆盖时跳过并回滚受影响的整个项目，保护源文件和原目标。
- 需要调度的任务指定 `priority`，在启动原生操作前等待 `task.ready`，若返回 `false` 或句柄已释放则退出。上限按任务计数，不限制单项任务内部的线程数，也不控制共享搜索索引服务。Windows 上的磁盘扫描、查重和目录大小统计线程还会请求系统后台模式。

## 全盘搜索快照

服务从待机唤醒、管理员模式的本地索引首次启动时，会按卷尝试恢复 NTFS 和 ReFS 搜索记录。手动重建会跳过读取。普通用户目录扫描和其他文件系统沿用原路径。搜索和自动计算大小保留独立设置，恢复搜索不会启用大小统计。

- 快照在运行账号的 `%LOCALAPPDATA%\VeloFiles\SearchIndex`，与 `FolderSizes` 分开。每卷一个文件，按文件系统类型和 64 位卷序列号命名。只保存名称、父子编号、目录标记和恢复所需的元数据。使用当前账号的 DPAPI 按 2 MiB 分块保护，每块绑定同一代快照、日志、游标和记录位置。临时文件完整写入并同步后才替换旧文件。每卷最多 1,200 万条、512 MiB，超限仍可扫描。
- 冷建保留枚举前的 USN 游标。恢复时先确认卷和日志连续性。NTFS 按文件编号回放，ReFS 用完整 128 位编号打开受影响的父目录，重读直属条目并为移入或重建的子树重新生成路径编号。多卷并行加载后在发布前再次追平日志。日志断档、硬链接变更无法判定、快照损坏或回放失败时重新扫描该卷。一次恢复应用至少 4,096 项变更或日志游标推进至少 8 MiB 时尝试更新快照。
- 已按文件编号排序时每条只保存 6 字节编号，位置由数组下标给出。批量构建时用有容量上限的临时表复用相同名称，发布前释放临时表。测试的核心内存估算仅含名称区、文件记录和基础编号表，不含目录哈希表、拼音、增量表、分配器和进程其他内存。

在管理员终端中，将 `VELOFILES_REFS_TEST_DIR` 指向现有的可写 ReFS 目录，确保系统临时目录位于 NTFS。以下用例使用隔离的临时文件、快照和本地管道，核对离线增删、目录移动、损坏回退、手动重建和双卷恢复，不安装服务。

```powershell
cargo test --release --locked --offline --manifest-path ext/quick-search/Cargo.toml --features service-tests --bin VeloFilesIndexService service_app::maintenance_tests::search_snapshots::live_search_snapshots -- --exact --ignored --nocapture
```

## 文件夹大小与搜索索引

- 「显示文件夹大小」控制列表、选中项合计和手动计算入口。关闭时取消列表中的计算任务，文件夹大小及包含文件夹的选中项合计显示为「—」。普通文件和属性窗口不受影响。切换时清空内存中的大小结果和变更游标，保留服务的磁盘快照。重新开启后，即使深层文件变更没有改变上级目录的修改时间，也会重新获取大小。手动计算会强制重扫。
- 开启自动计算后，可见窗格立即请求所在卷的大小表。其他已打开标签页的卷每隔两秒预热一个，未打开的卷按需建立。每个进程同一时间只加载一张大小表。对于 NTFS，索引服务或管理员进程在独立的低优先级线程上调用 `FSCTL_QUERY_FILE_LAYOUT`。按父目录文件编号汇总默认数据流的逻辑字节数和文件数，保留目录关系，不保存逐文件的大小表。普通搜索不会单独触发预热。
- 对提供 USN V3 日志的本地 ReFS 卷，搜索冷启动时只建立名称索引。收到大小请求后，后台恢复大小表或另行并行遍历。通过 `FileIdExtdDirectoryInfo` 获取目录项，用 `OpenFileById` 核对文件长度和硬链接数。搜索排除的 `.git` 等目录仍计入大小。服务继续通过 `ReadDirectoryChangesW` 更新搜索结果，大小统计使用独立的 USN V3 游标。
- ReFS 的目录表、服务请求和快照保留完整的 128 位文件编号和 64 位卷序列号。快照与 NTFS 分开保存，文件名为 `refs-<16 位十六进制卷序列号>.bin`。删除记录缺少名称时仍按父目录编号刷新，无法定位目录路径时使该卷的客户端路径缓存失效。
- 首次打开目录时，按卷序列号和完整文件编号查询。服务以管道调用者的身份逐个核对目录列举权限，只有整棵子树可读时才返回合计。每页先查当前可见目录，最多 256 项，首轮最多校验 4,096 个目录，预算 100 毫秒。超预算的子树逐棵补查一次，最多校验 65,536 个目录，预算 1.5 秒。专用线程池按 128 个目录分组，每个线程都要模拟调用者。补查结束会再次核对目录树。权限不足、记录缺失、仍超预算或结果不可靠时，未命中的目录沿用原扫描。扫描缓存最多保存 32,768 个完整目录，列表保留 2,000 项精确结果。扫描不完整时，大小列和选中项合计均显示横线“—”。部分统计的数值不缓存，也不参与大小排序。
- ReFS 查询跳过符号链接和目录联接。多硬链接等导致直属合计不完整时，在补查中只重读这些目录的直属条目，按名称逐项计数，并核对所有子目录编号。会话中记录已返回结果涉及的硬链接编号，经别名修改时使该卷路径缓存失效。未知重解析点仍回退。
- 自动扫描期间若目录表就绪，保留已完成项并让索引接管未完成的请求。手动计算不会被接管。目录监视器收到通知后按卷合并检查，深层写入及丢失的通知由 3 秒轮询兜底。
- 从建表开始，用 USN 日志标记发生变化的目录。开启搜索时 NTFS 复用搜索的日志游标。仅统计时按完整文件编号解析变更父目录的路径。后台线程按完整文件编号打开变更目录，只枚举直属条目并核对文件长度和硬链接数。文件变化时，沿祖先链更新字节数和文件数的差值。目录结构变化时，统一更新父子关系并重算受影响的祖先合计。刷新期间再次变更的目录归入下一批。待处理或不完整的分支回退到扫描。单次刷新限时 60 秒，单目录最多处理 65,536 个直属条目。仅有子目录的节点额外分配子目录列表和递归合计，权限结果只在当前请求中复用。首次读取上限为 120 秒、100 万个目录。失效目录超过 32,768 个时丢弃快照。日志不连续时清空快照，连续两次启动读取至少间隔 60 秒。
- 每个卷的快照保存在索引进程账户的 `%LOCALAPPDATA%\VeloFiles\FolderSizes\<卷序列号>.bin`。LocalSystem 服务和管理员桌面进程分别使用各自的账户目录。快照由 Windows DPAPI 保护，只含目录编号、父子关系、字节数、文件数、状态标记和日志检查点，不含文件名和路径。先将临时文件写入磁盘，再原子替换旧快照。保存失败时，内存表仍可用。
- 下次预热先校验卷序列号、日志编号和可用的 USN 范围。后台线程从最近一次成功保存的检查点回放日志，刷新受影响的目录后再发布内存表，不推进搜索游标。运行期间合并变更，在日志轮询时每隔至少 30 秒尝试保存有变化的表。每次原子替换写入完整快照和本批刷新前的游标，意外退出后可继续回放后续变更。快照缺失或损坏、日志断档、硬链接变动或回放超限时，后台重新建表。
- 文件变更使所在目录和祖先失效，目录移动还会清除新旧子树。日志中断、索引重建或变更记录超出容量时清除受影响卷的缓存。旧服务不支持新请求、没有可用日志或路径不在索引范围时沿用常规扫描。
- 验证时，可在有索引服务的 NTFS 卷创建两棵子树，打开父目录等待结果，修改深层文件后检查总大小和按大小排序，再移动子树并检查两侧。切换自动统计并验证手动重算，再用旧版关闭过搜索的配置验证独立统计。验证新协议需要运行本分支构建的服务，或使用管理员进程内索引。

在本机 NTFS 临时目录中验证真实布局时，使用管理员终端执行 `cargo test --locked --manifest-path ext/quick-search/Cargo.toml --lib mft::tests::live_ntfs_layout_matches_fixture -- --exact --ignored --nocapture`。测试创建 16,384 个临时文件，分别计时后台读取、含权限检查的首次查询、串行枚举和快照释放。普通权限可将用例名换成 `benchmark_first_directory_lookup` 验证模拟布局。

在相同管理员环境执行 `cargo test --locked --offline --manifest-path ext/quick-search/Cargo.toml --lib mft::snapshot::tests::live_snapshot_replays_offline_changes -- --exact --ignored --nocapture` 可验证持久化。测试使用隔离的临时快照，每次查询后释放内存表，对比首次建表和恢复后的结果，再修改深层文件、跨目录移动其父目录，检查移动两端和未变分支的合计。

在管理员终端运行 `cargo test --locked --offline --manifest-path ext/quick-search/Cargo.toml --features service-tests --bin VeloFilesIndexService service_app::maintenance_tests::live_maintenance -- --exact --ignored --nocapture` 可验收服务。测试读取最多两个本机 NTFS 卷的索引，在独立本地管道上调用服务请求处理代码，使用临时样本和隔离快照，不安装或替换系统服务。内存估算统计目录哈希表容量、分支结构和子目录数组，不包含分配器开销和搜索索引。

在管理员终端验证 ReFS 时，将示例盘符和临时目录改为本机 ReFS 卷及该卷上已存在的可写目录。第一条测试探测卷接口，第二条测试使用独立管道和快照，验证首次合并遍历、修改、移动、批量增删和离线变更回放。两条测试均不安装服务。

```powershell
$env:VELOFILES_REFS_TEST_ROOT = 'F:\'
$env:VELOFILES_REFS_TEST_DIR = 'F:\scratch'
cargo test --locked --offline --manifest-path ext/quick-search/Cargo.toml --lib mft::refs_probe::probe -- --exact --ignored --nocapture
cargo test --locked --offline --manifest-path ext/quick-search/Cargo.toml --features service-tests --bin VeloFilesIndexService service_app::maintenance_tests::live_refs_maintenance -- --exact --ignored --nocapture
```

### 大目录验收

在管理员终端设置真实 ReFS 仓库目录（`VELOFILES_TEST_REPOS`）和 NTFS 依赖目录（`VELOFILES_TEST_NPM`），可按需设置 `VELOFILES_TEST_EXTRA_SUBDIR` 指定 `VELOFILES_TEST_REPOS` 下的附加子目录。暂停构建，避免两次读取之间文件发生变化。测试使用独立服务管道和临时快照，分别查询父目录和至多 256 个子目录，首轮用独立遍历核对所有命中的字节数及文件数。耗时包含编号解析和管道往返，不含界面渲染。`layout_payload` 估算目录表内存，`read_transfer_bytes` 是进程读取传输量，包含管道读，不能当成物理磁盘读取量。应用内的 `folderSizeDiagnostics()` 返回最近一次索引查询的计数和耗时，不保存路径。

```powershell
$env:VELOFILES_TEST_REPOS = 'F:\repos'
$env:VELOFILES_TEST_NPM = Join-Path $env:APPDATA 'npm\node_modules'
cargo test --locked --offline --manifest-path ext/quick-search/Cargo.toml --features service-tests --bin VeloFilesIndexService service_app::maintenance_tests::workloads::live_development_trees -- --exact --ignored --nocapture
```

## 运行测试

```powershell
# Rust 单元测试
cargo test --manifest-path ext/disk-tree/Cargo.toml
cargo test --manifest-path ext/explorer-fs/Cargo.toml
cargo test --manifest-path ext/file-preview/Cargo.toml
cargo test --locked --manifest-path ext/plugin-host/Cargo.toml -- --test-threads=1
cargo test --manifest-path ext/os-shell/Cargo.toml
cargo test --manifest-path ext/quick-search/Cargo.toml --features service-tests

# TSX 单元测试（每次运行单个测试文件）
nsh test src/archivePath.test.tsx
nsh test src/batchRename.test.tsx
nsh test src/format.test.tsx
nsh test src/pathAutocomplete.test.tsx
nsh test src/store/actions.test.tsx

# 无头桌面 UI 端到端测试套件
nsh test App.test.tsx
nsh test tests/fileOps.test.tsx
nsh test tests/archivesAndPreview.test.tsx
nsh test tests/viewsAndTabs.test.tsx
nsh test tests/settingsAndLauncher.test.tsx
nsh test tests/indexService.test.tsx

# Windows Inno Setup 索引服务安装钩子测试
pwsh -File tests/windows-index-installer.ps1
./tests/check.ps1
./tests/core-only.ps1
nsh test tests/p1Productivity.test.tsx
nsh test tests/diskDedupeHealth.test.tsx
```

## 发版打包

Windows 请使用下方脚本。NSH 0.12.0 会将长缓存路径和短目录转换为不同格式，导致 UI 插件重启后无法从缓存恢复。脚本校验 `nsh-engine` 源码包的 SHA-256，在项目的 `.nsh` 内统一目录和文件的规范路径格式，并保留原有目录边界检查。直接执行 `nsh package` 会跳过这项修复。

可用 `pwsh -File tests/windows-extensions.ps1` 验证普通路径和长路径下的安装、升级、回滚和重启恢复。升级 NSH 时，先确认上游已修复这两种路径，再移除临时构建补丁。

```powershell
# 在 .nsh/out/release/ 下生成便携版 ZIP、Inno Setup 安装包与 SHA256SUMS.txt
pwsh -File scripts/package-windows.ps1 -SkipUpdateManifest

# 需要 Inno Setup 6。在隔离的注册表目录中测试重装和卸载。
pwsh -File tests/windows-explorer-uninstall.ps1
```

## 提交改动

提交 Pull Request 前请运行 `nsh check` 及相关单元测试和端到端测试。
