# VeloFiles development guide

[Back to the README](../README.md) · [简体中文](DEVELOPMENT.zh-CN.md) · [Plugin protocol](PLUGINS.md) · [External navigation](EXTERNAL_NAVIGATION.md)

Run the commands below from the repository root.

## Prerequisites
- **Windows 10 / 11 (x64 or ARM64)**
- **Rust 1.100+ toolchain** (`rustup` / `cargo`, MSVC target)
- **NSH CLI** (`nsh 0.12.0+`):
  ```powershell
  irm https://nsh.dev/install.ps1 | iex
  ```
- *(Optional)* **Inno Setup 6** (`iscc`) for building the Windows `.exe` installer

## Build & Run

```powershell

# 1. Build the bundled background index service binary
cargo build --release --manifest-path ext/quick-search/Cargo.toml --bin VeloFilesIndexService

# 2. Type-check Rust crates and TSX
nsh check

# 3. Bundle the desktop application
nsh build

# 4. Launch VeloFiles
nsh run
```

### Index service setup and runtime

`scripts/package-windows.ps1` embeds `scripts/index-service.iss` into Inno Setup. After copying files, the installer runs the bundled helper. Updates reuse backup, startup verification and rollback. The uninstaller checks ownership so an obsolete copy cannot remove a service managed from another location. An elevated setup reuses its privileges. Interactive setup can request UAC. Unelevated silent installs and removals skip machine service operations, so run unattended deployments elevated. Declining elevation leaves local features available.

Inno records the installed directory and attempted service release (`service-<version>/<build>`) for the current user. After a whole-app ZIP update, the first use of indexing checks the managed service and attempts an applicable update once. Release identity suppresses repeated prompts. Service versions determine upgrade order. Portable copies and development hosts do not install automatically. A successful manual takeover by either clears the installer ownership marker. Failure to commit the ownership change rolls back the image. Automatic upgrades check the recorded helper path before elevation and again under the setup lock. Only the recorded installer can remove the service during uninstall. Index status provides repair, rebuild and snapshot cleanup. Running indexes can recreate snapshots after changes.

Search runs by default after preferences load. A saved `quickSearchEnabled: false` stays in effect until the user explicitly enables built-in search in Settings. Other profiles omit the legacy key on save. The table describes internal session modes.

| Search | Automatic sizes | Background work |
| --- | --- | --- |
| Off | Off | Release this client's demand and enter standby after the last client leaves |
| On | Off | File names and live search updates |
| Off | On | Journal cursors and on-demand directory aggregates without file-name or application tables |
| On | On | Shared volume state; cold search builds the name index independently, and folder size requests restore or walk each drive on demand |

The service combines requests by pipe client process. Sessions refresh roughly every six seconds and expire after twenty seconds without a heartbeat. If the service is unavailable, elevated processes can index locally. Standard accounts fall back to user-folder search and recursive sizing. A size-only client does not wake a legacy search service.

Search uses `search_session` and `visible_search`. Only a server reporting `filtered_search` can serve file searches. Older clients use the same checks on the new server. The pipe thread impersonates the caller and checks list access to every directory and read access to the file using component-relative handles. It skips reparse points and failed opens. Directory handles are scoped to a single batch. Ranking widens to at most 4,096 candidates within a four-second budget, so restrictive ACLs can produce short result lists.

A service in the error state retries on demand at most once every 30 seconds. An individual NTFS or ReFS scan failure retries independently with a delay ranging from 2 to 60 seconds. The recovery worker replays the final journal entries outside the shared write lock. If a ReFS notification races publication, the worker catches up again from its last cursor. Active searches refresh after recovery. The client retains its working local index until the replacement is ready. To test access and recovery with disposable ACLs and isolated pipes, run the elevated test below with the same ReFS fixture directory as the session tests.

```powershell
cargo test --release --locked --offline --manifest-path ext/quick-search/Cargo.toml --features service-tests --bin VeloFilesIndexService service_app::maintenance_tests::access::live_access -- --exact --ignored --nocapture
```

`tests/windows-index-installer.ps1` compiles the Inno hooks and runs an isolated setup with a log in place of the elevated helper. To verify real drives, use an elevated shell with an NTFS temporary directory and set `VELOFILES_REFS_TEST_DIR` to an existing writable ReFS directory. This test only uses disposable data and isolated pipes.

```powershell
cargo test --release --locked --offline --manifest-path ext/quick-search/Cargo.toml --features service-tests --bin VeloFilesIndexService service_app::maintenance_tests::sessions::live_modes -- --exact --ignored --nocapture
```

### Index service releases

The client, service and installer read [service-release.txt](../ext/quick-search/service-release.txt). Compare the semantic version first, then the independent service build number. For example, `1.0.0/1` supersedes a legacy `1.0.0` without a build number (treated as zero). If the connected service has no usable version, the client compares binaries. Advance the service build only for a release that needs to replace the service. Rebuilding or changing the app version alone leaves it unchanged. Rebuild both components from the same source.

After verifying the pipe handshake, setup records the release in `VeloFilesIndexService.release` next to the installed service. This protects a stopped service from downgrade. Older installations without the file rely on the running service's report. Rollback restores the previous marker.

Setup backs up the old image, keeps the Windows service registration and checks that the replacement is running and reports the expected version and build over the pipe. Index construction can finish later. On failure, setup attempts to restore the old image and running state. Run `cargo test --manifest-path ext/quick-search/Cargo.toml --features service-tests` and `nsh test tests/indexService.test.tsx` to exercise these paths with temporary files and simulated services.

### Index diagnostics

Directory notifications refresh automatic sizes even in size-only mode. A three-second foreground poll covers missed changes. The app records folder size hits and scheduled recursive scans in `%LOCALAPPDATA%\VeloFiles\logs\velofiles.log` at most once per drive and outcome every 30 seconds.

Check `%LOCALAPPDATA%\VeloFiles\logs\index.log` under the indexing account (typically LocalSystem for the service). Entries include Unix time in milliseconds, service release, drive, snapshot outcomes, build times and USN recovery milestones. The logger omits file names and full paths, rotates at 512 KiB and keeps one backup. With `service-tests`, diagnostics go to stderr.

### Upgrading an existing checkout from NSH 0.11.1

If the generated host reports incompatible Rust types from two copies of `nsh-core`, check `.nsh/rust/Cargo.lock`. Run the following only if it contains both 0.11.1 and 0.12.0. This updates the local host lockfile without removing the build cache.

```powershell
cargo update --manifest-path .nsh/rust/Cargo.toml -p nsh-core@0.11.1 --precise 0.12.0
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

## Full-volume search snapshots

On wake from standby or initial elevated in-process startup, the indexer tries to restore each NTFS and ReFS volume. An explicit rebuild skips the read. User-folder scans and other file systems retain their previous behavior. Search and automatic folder sizes remain independent settings.

- Each running account stores snapshots under `%LOCALAPPDATA%\VeloFiles\SearchIndex`, separate from `FolderSizes`. Files are keyed by file system and 64-bit volume serial. They contain names, parent and entry IDs, directory flags and recovery metadata. Each 2 MiB block uses account-scoped DPAPI and identifies its generation, journal, cursor and record position. A flushed temporary file atomically replaces the old snapshot. Volumes exceeding 12 million records or 512 MiB still support scanning.
- Cold builds keep the pre-enumeration USN cursor. Restore verifies the volume and journal range, then replays NTFS file IDs or opens affected ReFS parents by full 128-bit ID, reconciles their entries and regenerates path keys for moved or recreated subtrees. A final journal drain follows the parallel volume loads before publication. Gaps, ambiguous hard links, invalid snapshots and failed replay trigger a fresh scan of the affected volume. A restore applying at least 4,096 changes or advancing the journal cursor by at least 8 MiB attempts to refresh the checkpoint.
- File-number order allows six-byte IDs with implicit array positions. Bulk loading shares matching names through a bounded temporary table released before publication. The test estimates core storage for file records, base IDs and name bytes only. Directory maps, pinyin, overlays, allocator overhead and other process memory are excluded.

For elevated acceptance, set `VELOFILES_REFS_TEST_DIR` to a writable existing ReFS directory with the system temporary directory on NTFS. This test uses isolated samples, snapshots and a local pipe to verify offline changes, subtree moves, corruption recovery, forced rebuilding and parallel reload without installing a service.

```powershell
cargo test --release --locked --offline --manifest-path ext/quick-search/Cargo.toml --features service-tests --bin VeloFilesIndexService service_app::maintenance_tests::search_snapshots::live_search_snapshots -- --exact --ignored --nocapture
```

## Folder sizes and the search index

**Show folder sizes** controls the list, selection totals and the manual recalculation command. Turning it off cancels list scans and shows a dash for folders. Files and the Properties dialog keep their usual sizes. Toggling the setting clears in-memory totals and journal cursors while retaining service snapshots. Re-enabling it requests fresh totals even when a nested edit left the parent modification time unchanged. Manual recalculation forces a rescan.

With automatic sizing enabled, visible panes request size tables for their indexed drives immediately. Other open tabs warm one drive every two seconds. Unopened drives wait for their first request. Each process loads at most one size table at a time. The service or elevated process uses `FSCTL_QUERY_FILE_LAYOUT` to sum logical bytes in unnamed data streams by parent file ID. The first successful read saves directory relationships and direct totals for later sessions. Search alone never starts the reader.

On local ReFS volumes with a readable USN V3 journal, a cold search scan builds the name index independently. A size request restores the table or starts a separate parallel walk. The size worker enumerates entries with `FileIdExtdDirectoryInfo` and checks lengths and link counts with `OpenFileById`. Search exclusions such as `.git` still count toward sizes. The service keeps `ReadDirectoryChangesW` for search and a separate USN V3 cursor for sizes.

ReFS tables, pipe requests and snapshots preserve 128-bit file IDs and the 64-bit volume serial. ReFS snapshots use `refs-<16-digit hex serial>.bin` beside the NTFS files. A delete record without a name still refreshes the parent by ID. When a directory path cannot be resolved, clients invalidate cached paths for that volume.

On a first visit the client queries by volume serial number and full file ID. The service impersonates the pipe client and checks listing access to every directory before returning a subtree total. Each page prioritizes the current viewport and requests up to 256 paths. The first pass has a budget of 4,096 directory checks and 100 ms. Deferred trees get one independent retry with up to 65,536 checks and 1.5 seconds. The dedicated pool groups checks in chunks of 128 and impersonates the pipe caller on every worker. Extended requests revalidate the plan before returning. Missing, denied or over-budget trees fall back to scanning. The client keeps up to 32,768 complete scanned totals and 2,000 exact display results. Incomplete scans show a dash (—) in the size column and selection total. Partial sizes are never cached or used for sorting.

ReFS skips symlinks and junctions. The second pass rereads only directories with incomplete direct totals, including hard links. It counts each name, checks the child IDs and tracks the linked file IDs in memory so writes through other names invalidate client paths. Unknown reparse tags still require fallback.

When a table becomes ready during an automatic scan, the client keeps completed results and switches pending work to the index. Manual scans continue independently. Directory notifications trigger coalesced journal checks per volume.

USN updates mark directories dirty from the start of enumeration. A background worker opens changed directories by full file ID, reads only their immediate entries and checks file lengths and link counts. File edits propagate byte and count differences to ancestors. Topology changes rebuild affected ancestor totals together. Later changes queue separately while that batch runs. Pending or incomplete branches fall back to scanning. Each refresh has a 60-second budget and each directory is limited to 65,536 direct entries. Only non-leaf directories allocate child arrays and store recursive totals. Permission results never cross request boundaries. A read is limited to 120 seconds and one million directories. A journal gap or more than 32,768 dirty directories discards the snapshot. The same journal session waits at least 60 seconds between build starts.

The index owner stores one DPAPI-protected snapshot per volume in `%LOCALAPPDATA%\VeloFiles\FolderSizes\<serial>.bin`. LocalSystem and elevated desktop processes use separate profiles. The file contains directory IDs, links, byte and file counts, validity flags and a journal checkpoint. It omits names and paths. After flushing a new file the worker atomically replaces the previous snapshot. A write failure leaves the in-memory table usable.

On the next warm-up, the worker validates the volume serial, journal ID and available USN range. A private cursor replays changes since the last successful checkpoint, including writes racing the previous read. The worker refreshes affected directories before publishing the restored table. Live polling coalesces changes and attempts to save a changed table at most once every 30 seconds. Each replacement stores the whole table and the cursor captured before its refresh. A crash leaves later changes available for replay. The search cursor stays independent. Missing or corrupt data, a journal gap, hard-link changes or replay overflow trigger a new background read. Scanning remains available throughout.

Foreground panes check tracked volumes every three seconds. A file change invalidates its containing directory and ancestors. Moving a directory also invalidates the old and new subtrees. A journal gap, index rebuild or history overflow invalidates the affected volume. Older services, unavailable journals and paths outside the index use regular scanning.

To verify the indexed path, use the service built from this branch or an elevated in-process index. On NTFS, create two sibling trees and wait for their totals. Edit a deeply nested file and check the total and size sort order. Move a subtree between siblings and check both totals. Toggle automatic sizing and verify manual recalculation. Repeat with a legacy search opt-out profile to exercise size-only mode.

For a live comparison, use an elevated terminal with a local NTFS temp directory and run `cargo test --locked --manifest-path ext/quick-search/Cargo.toml --lib mft::tests::live_ntfs_layout_matches_fixture -- --exact --ignored --nocapture`. The test creates 16,384 temporary files and times the background read, first permission-checked lookup, serial enumeration and snapshot release separately. Use `benchmark_first_directory_lookup` instead for synthetic layouts without elevation.

Run `cargo test --locked --offline --manifest-path ext/quick-search/Cargo.toml --lib mft::snapshot::tests::live_snapshot_replays_offline_changes -- --exact --ignored --nocapture` in the same elevated environment to verify persistence. The test drops the table between reads and uses an isolated temporary snapshot. It compares the cold and restored totals, edits a nested file, moves its parent and checks the updated totals on both sides and the unaffected sibling.

Use `cargo test --locked --offline --manifest-path ext/quick-search/Cargo.toml --features service-tests --bin VeloFilesIndexService service_app::maintenance_tests::live_maintenance -- --exact --ignored --nocapture` for the isolated service test in an elevated terminal. It scans up to two local NTFS volumes and exercises the service request handler over private local pipes. Temporary files, snapshots and the test endpoint are independent of the installed service. The memory estimate counts directory map capacity, branch payloads and child buffers. It excludes allocator overhead and the separate search index.

For ReFS, use an elevated terminal. Replace the example paths with a local ReFS volume and an existing writable directory on it. The first test probes volume capabilities. The second uses private pipes and snapshots to verify the combined scan, edits, moves, bulk creation and deletion, and offline replay. Neither installs a service.

```powershell
$env:VELOFILES_REFS_TEST_ROOT = 'F:\'
$env:VELOFILES_REFS_TEST_DIR = 'F:\scratch'
cargo test --locked --offline --manifest-path ext/quick-search/Cargo.toml --lib mft::refs_probe::probe -- --exact --ignored --nocapture
cargo test --locked --offline --manifest-path ext/quick-search/Cargo.toml --features service-tests --bin VeloFilesIndexService service_app::maintenance_tests::live_refs_maintenance -- --exact --ignored --nocapture
```

### Large directory verification

Use an elevated terminal and set the ReFS repository root (`VELOFILES_TEST_REPOS`) and NTFS dependency directory (`VELOFILES_TEST_NPM`). Optionally set `VELOFILES_TEST_EXTRA_SUBDIR` to a nested subdirectory under `VELOFILES_TEST_REPOS` for an additional measurement. Pause builds during the comparison. The test uses private pipes and temporary snapshots, measuring the parent separately from up to 256 children. It compares every first-pass hit with an independent walk. Lookup times include ID resolution and pipe round trips and exclude UI rendering. `layout_payload` estimates directory table memory. `read_transfer_bytes` measures process reads including pipe traffic and cannot measure physical disk traffic. The app exposes the latest indexed request counts and timings through `folderSizeDiagnostics()` without storing paths.

```powershell
$env:VELOFILES_TEST_REPOS = 'F:\repos'
$env:VELOFILES_TEST_NPM = Join-Path $env:APPDATA 'npm\node_modules'
cargo test --locked --offline --manifest-path ext/quick-search/Cargo.toml --features service-tests --bin VeloFilesIndexService service_app::maintenance_tests::workloads::live_development_trees -- --exact --ignored --nocapture
```

## Testing

```powershell
# Rust unit tests
cargo test --manifest-path ext/disk-tree/Cargo.toml
cargo test --manifest-path ext/explorer-fs/Cargo.toml
cargo test --manifest-path ext/file-preview/Cargo.toml
cargo test --locked --manifest-path ext/plugin-host/Cargo.toml -- --test-threads=1
cargo test --manifest-path ext/os-shell/Cargo.toml
cargo test --manifest-path ext/quick-search/Cargo.toml --features service-tests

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
nsh test tests/indexService.test.tsx

# Windows Inno Setup index service hook test
pwsh -File tests/windows-index-installer.ps1
nsh test tests/settingsAndLauncher.test.tsx
./tests/check.ps1
./tests/core-only.ps1
nsh test tests/p1Productivity.test.tsx
nsh test tests/diskDedupeHealth.test.tsx
```

## Release Packaging

Use the script below for Windows. NSH 0.12.0 can compare a long extension cache path and its parent in different Windows path formats, preventing the extension from loading from cache after restart. The script verifies the SHA-256 of the `nsh-engine` archive and builds a project-local copy under `.nsh` with consistent canonical paths on both sides of the directory checks. Running `nsh package` directly skips this fix.

Run `pwsh -File tests/windows-extensions.ps1` to test installation, upgrade, rollback and restart under normal and long paths. When upgrading NSH, verify both cases against the upstream runtime before retiring the build patch.

```powershell
# Generates .nsh/out/release/ with portable ZIP, Inno Setup installer, and SHA256SUMS.txt
pwsh -File scripts/package-windows.ps1 -SkipUpdateManifest

# Requires Inno Setup 6. Test reinstall and uninstall in an isolated registry subtree.
pwsh -File tests/windows-explorer-uninstall.ps1
```

## Submitting changes

Run `nsh check` and the relevant unit and end-to-end tests before opening a pull request.
