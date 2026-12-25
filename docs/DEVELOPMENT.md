# VeloFiles development guide

[Back to the README](../README.md) · [简体中文](DEVELOPMENT.zh-CN.md) · [Plugin protocol](PLUGINS.md)

Run the commands below from the repository root.

## Prerequisites
- **Windows 10 / 11 (x64 or ARM64)**
- **Rust 1.100+ toolchain** (`rustup` / `cargo`, MSVC target)
- **NSH CLI** (`nsh 0.11.0+`):
  ```powershell
  irm https://nsh.dev/install.ps1 | iex
  ```
- *(Optional)* **Inno Setup 6** (`iscc`) for building the Windows `.exe` installer

## Build & Run

```powershell

# 1. Build the optional background index service binary
cargo build --release --manifest-path ext/quick-search/Cargo.toml --bin VeloFilesIndexService

# 2. Type-check Rust crates and TSX
nsh check

# 3. Bundle the desktop application
nsh build

# 4. Launch VeloFiles
nsh run
```

### Index service releases

The client and service share [`BUNDLED_SERVICE_VERSION`](../ext/quick-search/src/service_ipc.rs), starting at `1.0.0`. Bump it when a release needs to replace the installed service. Rebuild the service and app from the same source. Leave it unchanged for UI or app version changes. The client compares file contents only for a connected legacy service without a usable version.

Setup backs up the old image, keeps the Windows service registration and checks that the replacement is running and reports the expected version over the pipe. Index construction can finish later. On failure, setup attempts to restore the old image and running state. Run `cargo test --manifest-path ext/quick-search/Cargo.toml` and `nsh test tests/indexService.test.tsx` to exercise these paths with temporary files and simulated services.

### Upgrading an existing checkout from NSH 0.10.1

If the generated host reports incompatible Rust types from two copies of `nsh-core`, check `.nsh/rust/Cargo.lock`. Run the following only if it contains both 0.10.1 and 0.11.0. This updates the local host lockfile without removing the build cache.

```powershell
cargo update --manifest-path .nsh/rust/Cargo.toml -p nsh-core@0.10.1 --precise 0.11.0
nsh check
```

## Window state and file task scheduling

- `src/store/prefs.ts` and `src/store/tabsFactory.ts` keep the public APIs. Preference storage and settings live in `preferences/`. Each window composes its own navigation, selection, listing, and search state from `tabs/`.
- `ext/explorer-fs/src/transfer.rs` manages job handles and progress. Its `transfer/` modules plan destinations, copy data, and run the work.
- Use `beginOperation` for operations that should prompt before quitting and `registerTask` for discardable work. Call `finish` when a result arrives and `dispose` when abandoning the task. A cancellation request can still produce partial results. Use `runFileJob` for file operations and `createJobChannels` for replaceable scan requests.
- The bottom bar shows file operations, supports cancelling queued work and lets you pause or resume transfers. Successful and cancelled operations leave the bar immediately and report their results in a toast. Expand the latest failure to see earlier failures. Failures remain until cleared or the app exits. Closing a window hands its jobs to the first remaining window. Git queries, automatic folder-size calculations, indexing and app updates stay out of the bar.
- All windows share a queue. Set the concurrency limit in **Settings → Files & folders** (1–6 jobs, default 3). Foreground work takes precedence over disk and duplicate scans, then maintenance. Jobs with the same priority start in queue order. Above one slot, one is reserved for foreground work. Paused jobs retain their slots. Lowering the limit lets running jobs finish.
- All windows in the same instance share file operation reservations. Copies can read the same source. Writes that overlap another operation on a path, parent or child are blocked immediately, including while waiting, paused or cancelling. Retry manually after the other task ends. Extracting an entire archive directly into an existing directory reserves that directory. Cross-volume moves check file identities, sizes and modification times before removing only the entries copied.
- Copies preserve symbolic links and Windows directory junctions, including broken links, without copying their targets. Relative links resolve from their new location. If a link cannot be created, choose Skip or Cancel. A new folder copy can skip just that link. Moves and overwrites skip the whole affected item to protect the source and the previous destination.
- To schedule a job, specify its `priority` and await `task.ready` before opening the native job. Stop if it resolves to `false` or the handle has been disposed. The limit counts jobs and excludes internal worker threads and the shared search index service. Windows disk scanning, deduplication scans and folder-size workers also request background thread mode.

## Testing

```powershell
# Rust unit tests
cargo test --manifest-path ext/disk-tree/Cargo.toml
cargo test --manifest-path ext/explorer-fs/Cargo.toml
cargo test --manifest-path ext/file-preview/Cargo.toml
cargo test --manifest-path ext/plugin-host/Cargo.toml
cargo test --manifest-path ext/plugin-process/Cargo.toml
cargo test --manifest-path ext/plugin-io/Cargo.toml --features host
cargo test --manifest-path plugins/git-integration/Cargo.toml
cargo test --manifest-path plugins/file-preview-pack/Cargo.toml
cargo test --manifest-path plugins/file-hasher/Cargo.toml
cargo test --manifest-path plugins/image-tools/Cargo.toml
cargo test --manifest-path plugins/batch-number/Cargo.toml
cargo test --manifest-path plugins/ambient-wallpaper/Cargo.toml
cargo test --manifest-path plugins/dev-snippets/Cargo.toml
cargo test --manifest-path plugins/export-tree/Cargo.toml
cargo test --manifest-path ext/os-shell/Cargo.toml
cargo test --manifest-path ext/quick-search/Cargo.toml

# TSX unit tests (one suite per invocation)
nsh test src/archivePath.test.tsx
nsh test src/batchRename.test.tsx
nsh test src/format.test.tsx
nsh test src/pathAutocomplete.test.tsx
nsh test src/store/actions.test.tsx

# Headless desktop UI E2E suites
nsh test App.test.tsx
nsh test tests/fileOps.test.tsx
nsh test tests/archivesAndPreview.test.tsx
nsh test tests/viewsAndTabs.test.tsx
nsh test tests/settingsAndLauncher.test.tsx
# Place signed release packages in .nsh/plugins/ or build with a pinned key (docs/PLUGINS.md).
# ./scripts/package-plugins.ps1 -KeyFile <external-key-file>
nsh test tests/gitStatus.test.tsx
nsh test tests/plugins.test.tsx
nsh test tests/p1Productivity.test.tsx
nsh test tests/diskDedupeHealth.test.tsx
```

## Release Packaging

```powershell
# Generates .nsh/out/release/ with portable ZIP, Inno Setup installer, and SHA256SUMS.txt
pwsh -File scripts/package-windows.ps1 -SkipUpdateManifest

# Requires Inno Setup 6. Test reinstall and uninstall in an isolated registry subtree.
pwsh -File tests/windows-explorer-uninstall.ps1
```

## Submitting changes

Run `nsh check` and the relevant unit and end-to-end tests before opening a pull request.
