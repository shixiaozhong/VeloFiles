# VeloFiles 待办

## 界面改进

- [ ] 更新欢迎引导页面。

## NSH 0.12.0 升级复查

截至 2026-12-30，本地和 CI 已升级至 NSH 0.12.0。以下逐项记录已清理项与仍需 Windows 实机验证的事项。原生文件拖放另见 [Windows 文件拖放](#windows-文件拖放)。

### 应用内拖放（`dragValue` / `onDrop`）

- [x] [#8517 滚动区外的隐藏目标仍能收到投放](https://github.com/longbridge/nsh/issues/8517)（[PR #8531](https://github.com/longbridge/nsh/pull/8531)，已合入 NSH 0.12.0，`7706b8b`）
  - 已清理：[FileColumnsView.tsx](src/components/FileColumnsView.tsx) 已移除 `createColumnClip` 与 `ColumnDropSurface`，直接将投放事件挂在列与行视图上；[TopTabTitleBar.tsx](src/components/TopTabTitleBar.tsx) 已移除传给 `createTabSlot` 的手动可见性判断，保留标签间隙排序热区，并在 [dragDrop.ts](src/store/dragDrop.ts) 补齐标题栏上下漂移区的水平标签索引映射（`f043f2f`）。
  - 已通过 `tests/viewsAndTabs.test.tsx` 与 `tests/fileOps.test.tsx` 回归。
- [x] [#8518 按住 Ctrl 或 Shift 时 Esc 未取消拖动](https://github.com/longbridge/nsh/issues/8518)（[PR #8533](https://github.com/longbridge/nsh/pull/8533)，已合入 NSH 0.12.0，`7706b8b`）
  - 已清理：移除 [ExplorerKeymaps.tsx](src/app/ExplorerKeymaps.tsx) 中的 `ctrl+escape` / `shift+escape` 额外绑定，以及 [fileDrag.ts](src/components/fileDrag.ts) 与 [tabDrag.ts](src/components/tabDrag.ts) 中的 `cancelled` 标记；保留 `Alt+Tab` 原生拖放交接。
  - 已通过 `tests/viewsAndTabs.test.tsx` 与 `tests/fileOps.test.tsx` 回归。

### 虚拟列表

- [ ] 复测切换标签、目录和窗格时的滚动位置恢复，评估移除 `scrollToOffset` 重试和 140 ms 保护期。此项独立于已完成的键盘选中项定位（#8520）。
  - NSH 0.12.0 未专门提及修复复用列表在相同目标 `contentOffset` 下的位置沿用问题，暂保留 [FileListView.tsx](src/components/FileListView.tsx) 的 0 ms / 50 ms 重试与 140 ms 保护期。
  - 需在详情、横向列表和网格中实机切换标签、目录和窗格，覆盖相同目标偏移和混合行高，确认首个可见项及行内偏移正确、立即手动滚动不会被拉回、选中项定位仍优先后再删除兜底。

### 快捷键和窗口

- [x] 升级后移除快捷键录制测试的 Linux 模拟（[PR #7692](https://github.com/longbridge/nsh/pull/7692)，已合入 NSH 0.12.0，`7706b8b`）。
  - 已将 [settingsAndLauncher.test.tsx](tests/settingsAndLauncher.test.tsx) 快捷键录制用例切回 `DESKTOP`（Windows 无头）并通过全量回归，保留[录制组件](src/components/settings/SettingsShortcutsSection.tsx)对单键绑定的处理。

- [x] [#8521 聚焦 `onTextInput` 视图时，无界面测试与 Windows 的 `notEditing` 行为不同](https://github.com/longbridge/nsh/issues/8521)（[PR #8537](https://github.com/longbridge/nsh/pull/8537)，已合入 NSH 0.12.0，`f043f2f`）
  - 已确认 NSH 0.12.0 无头驱动将聚焦的 `onTextInput` 视图视为 `editing`（与 Windows 一致），保留 [FileListView.tsx](src/components/FileListView.tsx) 的焦点/组字处理与 [ExplorerKeymaps.tsx](src/app/ExplorerKeymaps.tsx) 的 `fileKeyWhen`。
  - 新上游缺口：`nsh-testing 0.12.0` 无头驱动在 `keyboard.press` 遇到聚焦的 `onTextInput` 视图时会吞掉字符键但未派发 `EventKind::TextInput`，[viewsAndTabs.test.tsx](tests/viewsAndTabs.test.tsx) 暂将焦点移至当前标签测试 ASCII 键入跳转；待上游无头支持派发 `TextInput` 后再恢复直接聚焦列表的用例。
- [ ] [#8387 全局快捷键唤起启动器后未获得前台焦点](https://github.com/longbridge/nsh/issues/8387)（[PR #8458](https://github.com/longbridge/nsh/pull/8458)，已合入 NSH 0.12.0）
  - 现状：[launcher.ts](src/store/launcher.ts) 的 `ensureLauncherWindowForeground` 调用 [window_focus.rs](ext/os-shell/src/window_focus.rs) 按窗口标题激活。[QuickLauncherModal.tsx](src/components/QuickLauncherModal.tsx) 在 0、24、75、160 ms 重试聚焦。
  - 待实机验证：让其他应用保持前台，用全局快捷键首次打开和再次唤起启动器，再从托盘打开。确认首个按键进入搜索框，失焦能关闭且不会抢回焦点后再移除原生兜底、重试及 [App.tsx](App.tsx) 调用。

### 本地图片缓存

NSH 0.12.0 已合入 [PR #8557](https://github.com/longbridge/nsh/pull/8557)（检查文件变更时间）与 [PR #8538](https://github.com/longbridge/nsh/pull/8538)（重挂载刷新后上报新 `onLoad` 尺寸）。缩减 Blob 兜底前仍需在真实 Windows 完整应用中核对网格、详情和快速预览的像素与尺寸，并保留写入中检测与 PNG 完整性检查。

- [ ] [#8523 同大小、同修改时间的本地图片替换后仍显示旧图](https://github.com/longbridge/nsh/issues/8523)（[PR #8557](https://github.com/longbridge/nsh/pull/8557)，已合入 NSH 0.12.0）
  - 已完成代码改进：[FileGridList.tsx](src/components/file-list/FileGridList.tsx) 的失败记录已改为按 `imageRevision` 判断，同 URL 图片修复后可自动重试。
  - 待实机验证：将红色方块替换为同大小同修改时间的黄色方块（32×32、154 字节 PNG），确认同 URL 首次重挂载及手动刷新显示黄色，再评估缩减 [raster.rs](ext/file-preview/src/raster.rs) / [rasterSource.ts](src/components/preview/rasterSource.ts) 的 Blob 兜底。
- [ ] [#8524 Windows 重新挂载后图片已刷新，`onLoad` 仍报告旧尺寸](https://github.com/longbridge/nsh/issues/8524)（[PR #8538](https://github.com/longbridge/nsh/pull/8538)，已合入 NSH 0.12.0）
  - 待实机验证：用 160×32 蓝色长条替换 32×32 红色方块，跳过预取确认首次重挂载后台刷新后 `onLoad` 更新到 160×32，且同尺寸替换无重复回调或淡入，再评估简化 [DetailsPane.tsx](src/components/DetailsPane.tsx) 与 [QuickLookModal.tsx](src/components/QuickLookModal.tsx) 的兜底。

### 暂时保留的拖放逻辑

- [#5649 跨窗口拖放](https://github.com/longbridge/nsh/issues/5649) 只落地了 `DockArea` 标签拖出通知。自定义标签仍由 [tabDrag.ts](src/components/tabDrag.ts) 的 `createWindowTabDrop` 把接收区域扩到多显示器范围。文件由 [dragDrop.ts](src/store/dragDrop.ts) 交给 Windows OLE，按路径和结束后 500 ms 的时间窗识别本应用拖出的文件。
- [PR #5474 应用内拖放](https://github.com/longbridge/nsh/pull/5474) 未保留拖动源的开始和结束事件。[fileDrag.ts](src/components/fileDrag.ts) 用 `leaveTimer` 区分切换目标和结束拖动。文件和标签还在鼠标抬起时分别记录 Ctrl 和 Shift。等上游提供等效事件后再评估移除。

## Windows 文件拖放

### 先验证鼠标指针和操作是否一致

拖动文件时，鼠标箭头旁的「＋」表示复制。跟随鼠标的「移动到…」「复制到…」浮动提示由 VeloFiles 绘制。两者需要分别观察，再对照松手后文件的实际去向。

- [ ] 用临时文件在同一窗口和两个 VeloFiles 窗口之间分别测试。拖到同盘的另一个文件夹，确认提示为「移动到」时，鼠标旁是否仍有「＋」。
- [ ] 让鼠标停在同一个文件夹上，反复按下和松开 Ctrl。记录指针、浮动提示是否同步切换。按住 Ctrl 松开鼠标后立即松开 Ctrl，检查源文件是否保留。
- [ ] 如果确认指针与操作不一致，在 [drag_out.rs](ext/os-shell/src/drag_out.rs) 的 `GiveFeedback` 中验证能否只调整 VeloFiles 窗口之间的光标反馈。拖到其他应用时保留系统默认反馈。

### 接入 NSH 的拖拽事件

[PR #8490](https://github.com/longbridge/nsh/pull/8490) 已随 NSH 0.12.0 发布，提供 `onFileDragOver` 拖动位置/修饰键和 `onFileDrop` 松手修饰键状态。[NSH #5851](https://github.com/longbridge/nsh/issues/5851) 已关闭：上游暂不提供应用选择 move/copy/link 回报或读取 `allowedEffects`，NSH 会继续向来源回报 Copy（原生光标保持「＋」），由应用自行决定移动或复制。

[FileDragGhost.tsx](src/components/FileDragGhost.tsx) 现已优先使用 `onFileDragOver` 更新预览并在收到首个事件后停止逐帧轮询（`7706b8b`），仅暂留 `OsShell.externalDragPointer()` 作为首个事件前与无头测试夹具兜底。Windows 同应用投放仍使用 [drag_out.rs](ext/os-shell/src/drag_out.rs) 在 `QueryContinueDrag` 收到鼠标抬起时记录的 `controlAtDrop`，无法确认按键时保留源文件并复制。另有 [App.tsx](App.tsx) 安装的窗口钩子，用于从后台窗口起拖时延迟激活；后续清理轮询或 `controlAtDrop` 后保留该钩子，单独验证后台起拖和普通单击激活。

- [x] 确认包含新 API 的 NSH 版本（NSH 0.12.0），已升级本地和 CI（`f043f2f`）。
- [ ] 在 [FileDragGhost.tsx](src/components/FileDragGhost.tsx) 使用 `onFileDragOver` 更新预览（已接入并停止收到事件后的逐帧轮询，`7706b8b`；待实机验证跨窗口、不同显示缩放比例下的位置以及鼠标静止时 Ctrl 变化后再彻底移除 `OsShell.externalDragPointer()` 兜底）。
- [ ] 验证 `onFileDrop` 携带的 `modifiers.control` 与 `controlAtDrop` 在快速松开 Ctrl 和跨窗口投放时是否一致，再评估是否可以移除原生记录。
- [x] 在 [fileOps.test.tsx](tests/fileOps.test.tsx) 覆盖鼠标抬起后松开或按下 Ctrl、延迟投放回调、按键状态缺失及 `onFileDragOver` 预览更新。
- [ ] 在 Windows 实机核对下表。按 Esc 取消后，文件应保持原位，浮动提示和目标高亮应消失。

| 拖入普通文件夹的场景 | 预期结果 |
| --- | --- |
| VeloFiles 内同盘拖动，未按 Ctrl | 移动，源目录不再保留文件 |
| VeloFiles 内同盘拖动，松开鼠标时按住 Ctrl | 复制，源文件保留 |
| VeloFiles 内跨盘拖动 | 默认复制，源文件保留 |
| 从系统资源管理器拖入可复制的文件 | 沿用复制策略，源文件保留 |

### 后续评估

- [ ] 评估是否向 NSH 重新提出 `allowedEffects` / 自定义 `dropEffect` 需求（上游在 [#5851](https://github.com/longbridge/nsh/issues/5851) 明确暂不提供），或在 [drag_out.rs](ext/os-shell/src/drag_out.rs) 中自行处理同应用光标反馈。
- [ ] 分别评估 Shift 强制移动、Alt 创建快捷方式和右键拖放菜单。区分悬停预览与实际传输结果，避免在移动成功前向来源报告成功。
- [x] 评估使用 NSH 0.12.0 新增的 `<Window smoothWheel>`（#8418）统一替代各页面单独传给 `<Scroll>` 的 `smoothWheel` 属性。
  - 已在 [App.tsx](App.tsx) 的主/子资源管理器 `<Window>` 与悬浮启动器 `<Window id="launcher">` 统一绑定 `smoothWheel={smoothScrolling()}`，移除 13 个页面与列表组件中重复透传的 `smoothWheel` 属性；未显式覆写的 `<Scroll>`、`<List>` 及内置组件现均自动跟随窗口设置。

## 已完成的虚拟列表优化

两项均使用 NSH 0.11.1 现有接口，已向维护者反馈并关闭。混合行高的 [10 万行专项测试](tests/listVisibility.test.tsx) 已在无界面和 Windows 原生环境通过。

- [x] [#8519 跨屏框选不再从头扫描](https://github.com/longbridge/nsh/issues/8519#issuecomment-8124799650)（`186efea`）
  - [框选逻辑](src/components/file-list/marqueeSelection.tsx) 保留起始行和行内偏移，空白处用行间边界表示，拖动终点按已挂载行的实际位置判断。
  - [单行命中测试](src/components/file-list/listSources.test.tsx) 中，框选索引 90,000 的一行时，应用侧 `at()` 调用从 90,001 次降至 1 次。[跨屏测试](tests/viewsAndTabs.test.tsx) 从第 3 行右侧空白处拖至第 80 行，起始行回收后仍选中 78 项。
- [x] [#8520 键盘选中项就近滚动](https://github.com/longbridge/nsh/issues/8520#issuecomment-8124803374)（`df57120`）
  - 文件列表和快速启动器通过 [listVisibility.ts](src/components/file-list/listVisibility.ts) 跟踪完全可见的行。已完全可见时保持原位，超出范围时用 `scrollToIndex` 对齐相应边缘。跳到未挂载的索引 90,000 后重复定位，视口保持不动。
  - 若没有完全可见的行，默认对齐起始边。单行高于视口时不保证滚动距离最小。
