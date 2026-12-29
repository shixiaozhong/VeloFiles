import { computed, type InputRef, type JSX, keymap, linkedSignal, List, resource, Scroll, signal, View, windowSize } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { FileSystem, type FileEntry } from "explorer-fs";
import { compareNatural, quickAccessIcon } from "../format";
import { localizedDriveLabel, localizedQuickAccessLabel, t } from "../i18n";
import {
  activePathPicker, customFavorites, drives, isNonDirectoryPath, pathsEqual, quickGridItems,
  resolveShortcutNavigationPath, showHidden, smoothScrolling, type PathPickerRequest,
} from "../store";
import { childPath } from "../store/pathConflicts";
function isAbsoluteWindowsPath(p: string): boolean {
  return /^[a-z]:[\\/]/i.test(p) || /^\\\\(?![.?]\\)[^\\/:?*]+\\[^\\/:?*]+(?:\\|$)/.test(p.replace(/\//g, "\\"));
}
import { Button, Dialog, Icon, IconButton, Input, Text } from "../ui";
import { SelectField } from "../ui/SelectField";
import { focusRing, rowFeedback, rowShape } from "../ui/chrome";
import { FileEntryIcon, FolderShortcutIcon } from "./FileEntryIcon";
import { quickTone } from "./sidebar/sidebarShared";

function PickerRow(props: {
  label: string;
  icon: JSX.Element;
  file?: boolean;
  selected?: boolean;
  testID?: string;
  onPress: () => void;
}) {
  return (
    <BaseButton
      testID={props.testID}
      accessibilityLabel={props.file ? props.label : t("addressBar.navigateTo", { label: props.label })}
      selected={props.selected}
      onPress={props.onPress}
      style={rowShape()}
      focusVisibleStyle={focusRing()}
      class={`h-8 flex-row items-center gap-2 px-2 ${rowFeedback(props.selected)}`}
    >
      {props.icon}
      <Text class="min-w-0 flex-1 truncate text-foreground">{props.label}</Text>
      <If when={props.selected === undefined}>
        <Icon name="chevron-right" size={13} tone="muted" />
      </If>
    </BaseButton>
  );
}

export function PathPickerDialog() {
  return (
    <If when={activePathPicker()}>
      {(picker) => <PathBrowser picker={picker()} />}
    </If>
  );
}

function PathBrowser(props: { picker: PathPickerRequest }) {
  const picker = props.picker;
  const fileMode = picker.mode === "file";
  const id = fileMode ? "file-picker" : "folder-picker";
  const filter = picker.filter;
  const patterns = filter && Array.from(filter.extensions, (ext) => `*.${ext}`).join(", ");
  const typeOptions = filter ? [
    { id: "matching", label: () => `${filter.label} (${patterns})` },
    ...(filter.allowAll ? [{ id: "all", label: () => t("dialogs.allFiles") }] : []),
  ] : [];
  const showAll = signal(!filter);
  const accepts = (entry: FileEntry) =>
    showAll() || !filter || filter.extensions.has(entry.extension.toLowerCase());
  let pathInput: InputRef | undefined;
  const initial = picker.initialPath.trim();
  const request = signal<{ path: string; source: "initial" | "address" | "folder" }>({
    path: isAbsoluteWindowsPath(initial) ? initial : FileSystem.homeDir(),
    source: "initial",
  });
  const listing = resource(request, async (target, { signal: abort }) => {
    const hidden = showHidden();
    let path = target.path;
    let file: FileEntry | undefined;
    try {
      if (!isAbsoluteWindowsPath(path)) return { target, path, entries: null };
      // A saved folder may have moved, or an extraction destination may not exist yet.
      // Only fall back on first open. A typed path must be validated as entered.
      if (target.source === "initial" || (fileMode && target.source === "address")) {
        let parent = FileSystem.parentDir(path);
        while (parent) {
          const [entry] = await FileSystem.statEntries([path]);
          if (entry?.isDir || abort.aborted) break;
          if (entry && fileMode && path === target.path) file = entry;
          if (target.source !== "initial" && !file) break;
          path = parent;
          if (file) break;
          parent = FileSystem.parentDir(path);
        }
      }
      if (abort.aborted) return { target, path, entries: null };
      const { entries } = await FileSystem.listDir(path, hidden);
      const items = fileMode ? entries : entries.filter((entry) => entry.isDir);
      items.sort((a, b) => Number(b.isDir) - Number(a.isDir) || compareNatural(a.name, b.name));
      return { target, path, entries: items, file };
    } catch {
      return { target, path, entries: null };
    }
  });
  // A resource can retain its previous result while the next directory loads.
  const current = () => listing()?.target === request() ? listing() : undefined;
  const visible = computed(() => {
    const entries = current()?.entries ?? [];
    return showAll() ? entries : entries.filter((entry) => entry.isDir || accepts(entry));
  });
  // Clear edits on navigation only. A slow directory read must not replace typed text.
  const nameInput = linkedSignal<string | null>(() => {
    void request();
    return null;
  });
  const fileName = () => nameInput() ?? current()?.file?.name ?? "";
  const fileError = linkedSignal<string | null>(() => {
    void fileName();
    void showAll();
    return null;
  });
  const path = () => current()?.path ?? request().path;
  const input = linkedSignal<string | null>(() => {
    void request();
    return null;
  });
  const draft = () => input() ?? path();
  const edited = () => draft().trim() !== path();
  const parent = computed(() => FileSystem.parentDir(path()));
  const shortcuts = computed(() =>
    [...quickGridItems(), ...customFavorites()].filter((item) => !isNonDirectoryPath(item.path)),
  );
  let lastFilePress = 0;
  const visit = (path: string, source: "folder" | "address" = "folder") => {
    lastFilePress = 0;
    request.set({ path, source });
  };
  const goUp = () => {
    const folder = parent();
    if (folder) visit(folder);
  };
  const openPath = () => {
    const value = draft().trim().replace(/^"(.*)"$/, "$1");
    if (value) visit(value, "address");
  };
  const canConfirm = () => !!current()?.entries && !edited() && (!fileMode || !!fileName().trim());
  const confirm = async () => {
    if (!canConfirm()) return;
    if (!fileMode) {
      picker.finish(path());
      return;
    }
    const name = fileName();
    const value = name.trim().replace(/^"(.*)"$/, "$1");
    const candidate = isAbsoluteWindowsPath(value) ? value : childPath(path(), value);
    const location = request();
    // The file may have disappeared since the last listing. Never apply a stale result.
    const [entry] = await FileSystem.statEntries([candidate]).catch(() => []);
    if (request() !== location || name !== fileName() || edited()) return;
    if (!entry) fileError.set(t("dialogs.missingFile"));
    else if (entry.isDir) visit(entry.path);
    else if (!accepts(entry)) {
      fileError.set(filter && !filter.allowAll ? filter.mismatchMessage : t("dialogs.fileTypeMismatch"));
    } else picker.finish(entry.path);
  };
  keymap.bind(
    {
      "alt+up": goUp,
      "mod+l": () => {
        pathInput?.focus();
        pathInput?.setSelection(0, draft().length);
      },
      escape: () => picker.finish(),
    },
    { when: "always", overFocused: true },
  );

  return (
    <Dialog
      open
      title={picker.title}
      testID={id}
      width={620}
      onOpenChange={(open) => { if (!open) picker.finish(); }}
      footer={
        <>
          <Button label={t("common.cancel")} variant="secondary" size="md"
            testID={`${id}-cancel`} onPress={() => picker.finish()} />
          <Button label={fileMode ? t("dialogs.chooseFile") : t("dialogs.chooseFolder")} variant="primary" size="md"
            testID={`${id}-confirm`} disabled={!canConfirm()}
            onPress={() => void confirm()} />
        </>
      }
    >
      <View class="mb-2.5 flex-row items-center gap-2">
        <IconButton icon="arrow-up" accessibilityLabel={t("addressBar.upToParent")}
          shortcut="Alt+↑" disabled={!parent()} testID={`${id}-up`} onPress={goUp} />
        <Input
          ref={(ref) => (pathInput = ref)}
          value={draft()}
          onChange={(value) => input.set(value)}
          onSubmit={openPath}
          accessibilityLabel={fileMode ? t("common.path") : t("addressBar.folderPath")}
          placeholder={fileMode ? t("dialogs.shortcutPlaceholder") : t("addressBar.enterFolderPath")}
          testID={`${id}-path`}
          class="min-w-0 flex-1"
          autoFocus
          selectTextOnFocus
        />
        <IconButton icon="arrow-right" accessibilityLabel={t("common.open")}
          disabled={!draft().trim()} onPress={openPath} />
      </View>
      <View
        style={{ height: Math.min(320, Math.max(100, windowSize().height - (fileMode ? 330 : 260))) }}
        class="flex-row overflow-hidden rounded-(--radius) border border-border bg-background"
      >
        <Scroll class="w-[30%] border-r border-border bg-muted/40" contentClass="p-1.5 gap-0.5"
          smoothWheel={smoothScrolling()}>
          <Each of={shortcuts()} key={(item) => item.path}>
            {(item) => (
              <PickerRow
                icon={
                  <FolderShortcutIcon
                    path={item().path}
                    size={14}
                    systemSize={16}
                    fallbackIcon={quickAccessIcon(item().id ?? "folder")}
                    fallbackTone={quickTone(item().id)}
                  />
                }
                label={localizedQuickAccessLabel(item().id, item().label)}
                selected={pathsEqual(item().path, path())}
                onPress={() => visit(resolveShortcutNavigationPath(item()))}
              />
            )}
          </Each>
          <Text variant="detail" class="px-2 pb-1 pt-2 font-medium text-muted-foreground">
            {t("common.thisPc")}
          </Text>
          <Each of={drives()} key={(drive) => drive.path}>
            {(drive) => (
              <PickerRow
                icon={<Icon name="hard-drive" size={14} tone="primary" />}
                label={localizedDriveLabel(drive().label)}
                selected={pathsEqual(drive().path, path())}
                onPress={() => visit(drive().path)}
              />
            )}
          </Each>
        </Scroll>
        <If when={visible().length} else={
          <View class="flex-1 items-center justify-center gap-2 p-3">
            <Text class="text-center text-muted-foreground">
              {!current() ? t("common.loading")
                : !current()?.entries ? t("fileList.couldNotOpenFolder")
                : fileMode ? t("dialogs.noMatchingFiles") : t("actions.noFoldersInView")}
            </Text>
            <If when={current()?.entries === null}>
              <Button icon="refresh-cw" label={t("common.retry")} onPress={openPath} />
            </If>
          </View>
        }>
          <List
            each={visible()}
            keyExtractor={(entry) => entry.path}
            estimatedItemSize={32}
            class="flex-1 min-w-0"
            contentClass="p-1.5"
            smoothWheel={smoothScrolling()}
          >
            {(entry) => (
              <PickerRow
                icon={<FileEntryIcon entry={entry()} size={16} />}
                label={entry().name}
                file={!entry().isDir}
                selected={entry().isDir ? undefined : fileName() === entry().name}
                testID={`${id}-entry-${entry().name}`}
                onPress={() => {
                  if (entry().isDir) return visit(entry().path);
                  const now = Date.now();
                  const doubleClick = fileName() === entry().name && now - lastFilePress < 420;
                  lastFilePress = now;
                  input.set(null);
                  nameInput.set(entry().name);
                  if (doubleClick) void confirm();
                }}
              />
            )}
          </List>
        </If>
      </View>
      <If when={fileMode}>
        <View class="mt-2.5 gap-1">
          <View class="flex-row items-center gap-2">
            <Text class="text-foreground">{t("dialogs.fileName")}</Text>
            <Input
              testID="file-picker-name"
              value={fileName()}
              onChange={(value) => nameInput.set(value)}
              onSubmit={() => void confirm()}
              accessibilityLabel={t("dialogs.fileName")}
              invalid={!!fileError()}
              class="h-8 min-w-0 flex-1"
            />
            <If when={filter}>
              <SelectField
                testID="file-picker-type"
                accessibilityLabel={t("dialogs.fileType")}
                width={200}
                popupMinWidth={filter && filter.extensions.size > 1 ? Math.min(456, windowSize().width - 24) : undefined}
                value={showAll() ? "all" : "matching"}
                options={typeOptions}
                onChange={(value) => showAll.set(value === "all")}
              />
            </If>
          </View>
          <If when={fileError()}>
            {(message) => <Text variant="detail" class="text-destructive">{message()}</Text>}
          </If>
        </View>
      </If>
    </Dialog>
  );
}
