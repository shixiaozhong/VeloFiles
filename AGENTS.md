# 版本管理

只有用户明确要求调整版本时，才修改主程序版本号、Build、SDK 版本、扩展 API 版本、插件版本或 UI 构建号。开发、重构、测试、打包和提交本身都不授权升版。插件兼容性按扩展 API 判断，不能用主程序版本号替代。

# Cargo 使用规则

- 日常开发、编译、检查和测试使用 `cargo-fast`，例如 `cargo-fast build`、`cargo-fast check` 和 `cargo-fast test`。多个 worktree 共用构建缓存。
- 正式打包和发布使用官方 `cargo`，包括主程序、索引服务、插件及签名工具的构建。打包前用 `cargo -V` 确认当前环境使用的是官方版本，避免 `cargo-fast` 忽略 `--target-dir` 导致打包脚本读取错误的产物。

# 提交与 PR 合并

- 有关联 Issue 的提交（包括 Squash 合并提交）必须在正文中单独写一行 `Refs #Issue编号`，例如 `Refs #36`。关联多个 Issue 时逐行列出，放在 `Co-authored-by` 之前。
- 所有 PR 统一使用 **Squash and merge**（`gh pr merge --squash`），每个 PR 在目标分支上保留一个提交。
- 合并提交标题以 `(#PR编号)` 结尾，例如 `feat(preview): add RAW support (#35)`。使用实际合并的 PR 编号。
- 合并前核对 PR 关联的 Issue 和描述中的 `Fixes`、`Closes`、`Resolves`，将对应的 Issue 编号写入合并提交正文的 `Refs` 行。
- 保留原贡献者为主作者。维护者 `@shixiaozhong` 参与修改时，在提交正文末尾用 `Co-authored-by` 标注为共同作者。拆分或代开 PR 时也要保留原作者署名。
- 合并后在 GitHub 核对提交标题、PR 关联、正文中的 `Refs` 行及作者署名。
