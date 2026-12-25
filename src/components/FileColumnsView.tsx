import {
  allocateDropSlotId,
  cancelPendingRename,
  handleItemAuxClick,
  scheduleRenameOnSelectedClick,
  type ExternalDrop,
} from "./file-list/fileListInteractions";
import { collectEntriesInRange, prefetchListEntryIcons } from "./file-list/listPrefetch";
import type { ListRef, ScrollRef } from "nsh";
import { cleanup, computed, effect, List, resource, Scroll, signal, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { FileSystem, type FileEntry } from "explorer-fs";
import { displayEntryName, sortEntries } from "../format";
import { t } from "../i18n";
import {
  activePane,
  cancelGitStatusChannel,
  clearSelection,
  clearTypeAhead,
  clipboard,
  compactView,
  currentWindowId,
  detailsOpen,
  gitLocalDrivesOnly,
  gitMaxChildRepos,
  gitMaxConcurrency,
  gitRefreshSeq,
  gitScanChildRepos,
  gitShowIgnoredBadge,
  gitTimeoutSecs,
  isGitStatusActive,
  isInlineRenaming,
  isNonDirectoryPath,
  isPathBeingDragged,
  navigate,
  openEntry,
  paneState,
  paneVisibleEntries,
  pathsEqual,
  registerColumnListing,
  requestGitStatusForDir,
  requestPaneFocus,
  selectionScrollSeq,
  selectOnly,
  setActivePane,
  showFileExtensions,
  showHidden,
  smoothScrolling,
  sidebarOpen,
  sortDirForPath,
  sortKeyForPath,
  type PaneId,
} from "../store";
import { Icon, MOTION_CLASSES, Text, TruncatedText } from "../ui";
import { createArrayListSource } from "./file-list/listSources";
import { createFolderDropTarget, entryDragValue } from "./fileDrag";
import { FileDragPreview } from "./FileDragGhost";
import { FileEntryIcon } from "./FileEntryIcon";
import { InlineRenameInput } from "./InlineRenameInput";

let lastColPress = { path: "", at: 0 };

function normalize(p: string): string {
  return p.replace(/[\\/]+$/, "").toLowerCase();
}

type ColumnViewport = { x: number; width: number };
type ColumnClip = { left: number; right: number } | null;

// NSH hit-tests the full frame of a drop target even behind the edge of a
// horizontal Scroll. Restrict the native targets to the visible strip so a
// hidden folder cannot intercept a drop on the sidebar or Details.
function createColumnClip(viewport: () => ColumnViewport) {
  const frame = signal({ x: 0, width: 0 });
  const clip = computed<ColumnClip>(() => {
    const col = frame();
    const view = viewport();
    const left = Math.max(0, view.x - col.x);
    const right = Math.max(0, col.x + col.width - view.x - view.width);
    return left + right < col.width ? { left, right } : null;
  });
  return { clip, frame };
}

function ColumnDropSurface(props: {
  clip: ColumnClip;
  drop: ReturnType<typeof createFolderDropTarget>;
}) {
  return (
    <If when={props.clip}>
      {(clip) => (
        <View
          class="absolute inset-y-0 pointer-events-none"
          style={{ left: clip().left, right: clip().right }}
          canDrop={props.drop.canDrop}
          onDragEnter={props.drop.enter}
          onDragLeave={props.drop.leave}
          onDrop={props.drop.drop}
        />
      )}
    </If>
  );
}

function ColumnRow(props: {
  clip: ColumnClip;
  pane: PaneId;
  entry: FileEntry;
  ancestor?: boolean;
  selected: boolean;
  cut?: boolean;
  renaming?: boolean;
  externalDrop: ExternalDrop;
  onPress: () => void;
}) {
  const drop = createFolderDropTarget(
    allocateDropSlotId(props.pane, "columns"),
    () => props.entry.isDir ? props.entry.path : "",
    () => props.entry.name,
  );
  return (
    <View
      onAuxClick={(e) => {
        if (!props.renaming) handleItemAuxClick(props.entry, e);
      }}
      dragValue={props.renaming ? undefined : entryDragValue(props.pane, props.entry, props.ancestor)}
      dragPreview={<FileDragPreview pane={props.pane} path={props.entry.path} />}
      class="relative"
    >
      <If when={props.entry.isDir}>
        <ColumnDropSurface clip={props.clip} drop={drop} />
      </If>
      <BaseButton
        selected={props.selected}
        onFileDragEnter={() => props.externalDrop.enter(props.entry)}
        onFileDragLeave={props.externalDrop.leave}
        onFileDrop={(e) => props.externalDrop.drop(e.uris, props.entry)}
        accessibilityLabel={props.entry.name}
        onPress={() => {
          if (!props.renaming) props.onPress();
        }}
        class={`${
          compactView() ? "h-6" : "h-7"
        } flex-row items-center gap-2 rounded-(--radius) px-2 hover:bg-muted active:bg-accent selected:bg-accent ${
          drop.hovered() || props.externalDrop.hovered(props.entry) ? "ring-2 ring-inset ring-primary" : ""
        } focus-visible:outline-2 focus-visible:outline-ring ${
          props.cut || isPathBeingDragged(props.entry.path) ? "opacity-50" : ""
        } ${MOTION_CLASSES.hoverWash}`}
      >
        <FileEntryIcon entry={props.entry} size={16} />
        <If
          when={props.renaming}
          else={
            <TruncatedText
              text={displayEntryName(props.entry, showFileExtensions())}
              tooltipText={props.entry.name}
              class={`min-w-0 flex-1 overflow-hidden truncate text-xs text-foreground ${
                props.ancestor && props.selected ? "font-medium" : ""
              }`}
            />
          }
        >
          <InlineRenameInput entry={props.entry} variant="columns" />
        </If>
        <If when={props.entry.isDir}>
          <Icon name="chevron-right" size={12} tone="muted" />
        </If>
      </BaseButton>
    </View>
  );
}

function AncestorColumn(props: {
  viewport: ColumnViewport;
  externalDrop: ExternalDrop;
  pane: PaneId;
  dirPath: string;
  label: string;
  activeChildPath: string;
}) {
  const { clip, frame } = createColumnClip(() => props.viewport);
  const listing = resource(
    () => `${props.dirPath}\0${showHidden() ? 1 : 0}`,
    async (key) => {
      const [dirPath, hiddenFlag] = key.split("\0");
      return FileSystem.listDir(dirPath, hiddenFlag === "1");
    },
  );

  cleanup(registerColumnListing(props.dirPath, () => listing.refetch()));
  const columnDrop = createFolderDropTarget(
    `column:${props.pane}:${props.dirPath}`,
    () => props.dirPath,
    () => props.label,
  );

  const sorted = computed<FileEntry[]>(() =>
    sortEntries(
      listing()?.entries ?? [],
      sortKeyForPath(props.dirPath),
      sortDirForPath(props.dirPath),
    ),
  );
  const sortedSource = computed(() => createArrayListSource(sorted()));

  const ownerWin = currentWindowId();
  const colGitChannel = () => `git-col:${ownerWin}:${props.pane}:${props.dirPath}`;
  let colDisposed = false;
  let colGitSeq = 0;
  effect(() => {
    const enabled = isGitStatusActive();
    void gitShowIgnoredBadge();
    void gitScanChildRepos();
    void gitLocalDrivesOnly();
    void gitTimeoutSecs();
    void gitMaxChildRepos();
    void gitMaxConcurrency();
    void gitRefreshSeq();
    const dirPath = props.dirPath;
    const list = sorted();
    const channel = colGitChannel();
    const seq = ++colGitSeq;
    queueMicrotask(() => {
      if (colDisposed || seq !== colGitSeq) return;
      if (enabled && !isNonDirectoryPath(dirPath) && list.length > 0) {
        requestGitStatusForDir(dirPath, list, { channel, force: false });
      } else {
        cancelGitStatusChannel(channel);
      }
    });
  });
  cleanup(() => {
    colDisposed = true;
    const channel = colGitChannel();
    queueMicrotask(() => cancelGitStatusChannel(channel));
  });

  const isHighlighted = (entryPath: string) =>
    normalize(entryPath) === normalize(props.activeChildPath);

  return (
    <View
      onLayout={({ bounds }) => frame.set({ x: bounds.origin.x, width: bounds.size.width })}
      class={`relative flex-1 min-w-56 border-r border-border bg-card ${
        columnDrop.hovered() ? "ring-2 ring-inset ring-primary/60" : ""
      }`}
    >
      <ColumnDropSurface clip={clip()} drop={columnDrop} />
      <View class="h-8 flex-row items-center border-b border-border px-3">
        <Text class="flex-1 truncate text-xs font-medium text-muted-foreground">
          {props.label}
        </Text>
      </View>
      <If
        when={listing.state() === "pending" && sorted().length === 0}
        else={
          <List
            each={sortedSource()}
            keyExtractor={(e) => e.path}
            estimatedItemSize={compactView() ? 26 : 32}
            smoothWheel={smoothScrolling()}
            onPrefetch={({ first, last }) => {
              const upcoming = collectEntriesInRange(sortedSource(), first, last, (entry) => entry);
              prefetchListEntryIcons(upcoming, 16);
            }}
            class="flex-1"
            contentClass={compactView() ? "p-1 gap-0" : "p-1.5 gap-0.5"}
          >
            {(entry) => (
              <ColumnRow
                clip={clip()}
                pane={props.pane}
                entry={entry()}
                ancestor
                externalDrop={props.externalDrop}
                selected={isHighlighted(entry().path)}
                onPress={() => {
                  cancelPendingRename();
                  const item = entry();
                  if (item.isDir) {
                    navigate(item.path, props.pane);
                  } else {
                    navigate(props.dirPath, props.pane);
                    selectOnly(item.path, props.pane);
                  }
                }}
              />
            )}
          </List>
        }
      >
        <View class="flex-1 items-center justify-center p-4">
          <Text class="text-xs text-muted-foreground">{t("common.loading")}</Text>
        </View>
      </If>
    </View>
  );
}

function ActiveColumn(props: {
  pane: PaneId;
  label: string;
  externalDrop: ExternalDrop;
  viewport: ColumnViewport;
}) {
  const { clip, frame } = createColumnClip(() => props.viewport);
  const entries = () => paneVisibleEntries(props.pane);
  const entriesSource = computed(() => createArrayListSource(entries()));
  const selectedSet = computed(() => {
    const set = new Set<string>();
    for (const p of paneState(props.pane).selectedPaths) {
      set.add(normalize(p));
    }
    return set;
  });
  const cutSet = computed(() => {
    const clip = clipboard();
    if (!clip || clip.mode !== "cut") return null;
    const set = new Set<string>();
    for (const p of clip.paths) {
      set.add(normalize(p));
    }
    return set;
  });
  const isSelected = (path: string) => selectedSet().has(normalize(path));
  const isCut = (path: string) => {
    const set = cutSet();
    return set !== null && set.has(normalize(path));
  };
  const listRef = signal<ListRef | undefined>(undefined);
  let lastHandledScrollSeq = 0;
  let pendingScrollSeq = 0;
  let pendingScrollTarget = "";

  effect(() => {
    const seq = selectionScrollSeq();
    const ref = listRef();
    if (seq === 0 || seq === lastHandledScrollSeq || activePane() !== props.pane || !ref) return;
    const focusPath = paneState(props.pane).selectionFocus;
    if (!focusPath) {
      lastHandledScrollSeq = seq;
      return;
    }
    const focusKey = normalize(focusPath);
    if (pendingScrollSeq !== seq) {
      pendingScrollSeq = seq;
      pendingScrollTarget = focusKey;
    } else if (pendingScrollTarget !== focusKey) {
      lastHandledScrollSeq = seq;
      return;
    }
    const idx = entries().findIndex((e) => pathsEqual(e.path, focusPath));
    if (idx !== -1) {
      lastHandledScrollSeq = seq;
      ref.scrollToIndex({ index: idx, animated: false });
    }
  });

  const handlePress = (entry: FileEntry) => {
    if (entry.isDir) {
      cancelPendingRename();
      navigate(entry.path, props.pane);
      return;
    }
    const now = Date.now();
    if (lastColPress.path === entry.path && now - lastColPress.at < 420) {
      cancelPendingRename();
      lastColPress = { path: "", at: 0 };
      openEntry(entry, props.pane);
    } else {
      lastColPress = { path: entry.path, at: now };
      scheduleRenameOnSelectedClick(props.pane, entry);
      selectOnly(entry.path, props.pane);
    }
  };

  return (
    <View
      onLayout={({ bounds }) => frame.set({ x: bounds.origin.x, width: bounds.size.width })}
      class="flex-1 min-w-56 bg-card"
    >
      <View class="h-8 flex-row items-center justify-between border-b border-border px-3">
        <Text class="flex-1 truncate text-xs font-semibold text-foreground">
          {props.label}
        </Text>
        <Text class="text-xs text-muted-foreground tabular-nums">
          {entries().length}
        </Text>
      </View>
      <If
        when={entries().length > 0}
        else={
          <View class="flex-1 items-center justify-center p-6">
            <Text class="text-xs text-muted-foreground">{t("fileList.emptyFolderShort")}</Text>
          </View>
        }
      >
        <List
          ref={(r) => {
            queueMicrotask(() => listRef.set(r));
          }}
          each={entriesSource()}
          keyExtractor={(e) => e.path}
          estimatedItemSize={compactView() ? 26 : 32}
          smoothWheel={smoothScrolling()}
          onPress={() => {
            cancelPendingRename();
            clearTypeAhead();
            setActivePane(props.pane);
            clearSelection(props.pane);
            requestPaneFocus();
          }}
          onPrefetch={({ first, last }) => {
            const upcoming = collectEntriesInRange(entriesSource(), first, last, (entry) => entry);
            prefetchListEntryIcons(upcoming, 16);
          }}
          class="flex-1"
          contentClass={compactView() ? "p-1 gap-0" : "p-1.5 gap-0.5"}
        >
          {(entry) => (
            <ColumnRow
              clip={clip()}
              pane={props.pane}
              entry={entry()}
              externalDrop={props.externalDrop}
              selected={isSelected(entry().path)}
              renaming={isInlineRenaming(props.pane, entry().path)}
              cut={isCut(entry().path)}
              onPress={() => handlePress(entry())}
            />
          )}
        </List>
      </If>
    </View>
  );
}

/** Miller Columns view showing equal-width columns with auto-scroll to the active leaf column. */
export function FileColumnsView(props: { pane: PaneId; externalDrop: ExternalDrop }) {
  let scrollRef: ScrollRef | undefined;
  const viewport = signal({ x: 0, width: 0 });

  const segments = computed(() => FileSystem.pathSegments(paneState(props.pane).path));

  const visibleSegments = computed(() => {
    const all = segments();
    const limit = 8;
    return all.length > limit ? all.slice(all.length - limit) : all;
  });

  const ancestorColumns = computed(() => {
    const segs = visibleSegments();
    if (segs.length <= 1) return [];
    return segs.slice(0, segs.length - 1).map((seg, i) => ({
      path: seg.path,
      label: seg.label,
      nextPath: segs[i + 1].path,
    }));
  });

  const currentLabel = () => {
    const segs = visibleSegments();
    return segs.length > 0 ? segs[segs.length - 1].label : paneState(props.pane).path;
  };

  effect(() => {
    paneState(props.pane).path;
    detailsOpen();
    sidebarOpen();
    const scrollToEnd = () => {
      scrollRef?.scrollTo({ x: 99999, y: 0, animated: false });
    };
    const t1 = setTimeout(scrollToEnd, 0);
    const t2 = setTimeout(scrollToEnd, 60);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  });

  return (
    <View class="flex-1 min-w-0 overflow-hidden bg-card">
      <Scroll
        ref={(r) => (scrollRef = r)}
        horizontal
        testID="columns-view"
        onLayout={({ bounds }) => viewport.update((v) => ({ ...v, width: bounds.size.width }))}
        onScroll={({ offset }) => viewport.update((v) => ({ ...v, x: offset.x }))}
        class="flex-1"
        contentClass="flex-row min-h-full min-w-full"
      >
        <Each of={ancestorColumns()} key={(col) => col.path}>
          {(col) => (
            <AncestorColumn
              viewport={viewport()}
              externalDrop={props.externalDrop}
              pane={props.pane}
              dirPath={col().path}
              label={col().label}
              activeChildPath={col().nextPath}
            />
          )}
        </Each>

        <ActiveColumn viewport={viewport()} externalDrop={props.externalDrop} pane={props.pane} label={currentLabel()} />
      </Scroll>
    </View>
  );
}
