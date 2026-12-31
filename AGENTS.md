# 版本管理

只有用户明确要求调整版本时，才修改主程序版本号、Build、SDK 版本、扩展 API 版本、插件版本或 UI 构建号。开发、重构、测试、打包和提交本身都不授权升版。插件兼容性按扩展 API 判断，不能用主程序版本号替代。

# PR 合并

- 所有 PR 统一使用 **Squash and merge**（`gh pr merge --squash`），每个 PR 在目标分支上保留一个提交。
- 合并提交标题以 `(#PR编号)` 结尾，例如 `feat(preview): add RAW support (#35)`。使用实际合并的 PR 编号。
- 保留原贡献者为主作者。维护者 `@shixiaozhong` 参与修改时，在提交正文末尾用 `Co-authored-by` 标注为共同作者。拆分或代开 PR 时也要保留原作者署名。
- 合并后在 GitHub 核对提交标题、PR 关联及作者署名。
