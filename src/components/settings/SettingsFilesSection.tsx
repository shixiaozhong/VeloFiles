// Files & Folders settings section (hidden items, tags, auto folder sizes, Quick Access sync, pinned shell verbs).
import { Image, signal, View } from "nsh";
import { Switch } from "nsh/base";
import { t } from "../../i18n";
import {
  autoCalculateFolderSizes,
  clearPinnedShellVerbs,
  fileTagsEnabled,
  movePinnedShellVerb,
  pinnedShellVerbs,
  quickAccessSyncing,
  quickAccessSyncStatus,
  rememberFolderView,
  reorderPinnedShellVerb,
  setAutoCalculateFolderSizes,
  setFileTagsEnabled,
  setRememberFolderView,
  showHidden,
  syncWindowsQuickAccessNow,
  togglePinnedShellVerb,
  toggleShowHidden,
} from "../../store";
import { setTaskLimit } from "../../store/backgroundTasks";
import { MAX_TASKS, MIN_TASKS } from "../../store/taskScheduler";
import { taskLimit } from "../../store/taskSettings";
import { Badge, Button, Icon, IconButton, Text } from "../../ui";
import { SettingCard, SETTINGS_KEYWORDS, type ShowCardFn } from "./settingsShared";

interface PinnedVerbDragPayload {
  kind: "pinned-verb";
  key: string;
}

function isPinnedVerbDrag(value: unknown): value is PinnedVerbDragPayload {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as PinnedVerbDragPayload).kind === "pinned-verb" &&
    typeof (value as PinnedVerbDragPayload).key === "string"
  );
}

export function SettingsFilesSection(props: { showCard: ShowCardFn }) {
  const dropIndicator = signal<{ key: string; edge: "before" | "after" } | null>(null);

  return (
    <>
      <If when={props.showCard("files", SETTINGS_KEYWORDS.folderView)}>
        <SettingCard
          title={t("settings.rememberFolderView.title")}
          description={t("settings.rememberFolderView.desc")}
          right={
            <Switch
              checked={rememberFolderView()}
              onChange={({ checked }) => setRememberFolderView(checked)}
              accessibilityLabel={t("settings.rememberFolderView.title")}
              trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
              thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
            />
          }
        />
      </If>

      <If when={props.showCard("files", SETTINGS_KEYWORDS.hidden)}>
        <SettingCard
          title={t("settings.hidden.title")}
          description={t("settings.hidden.desc")}
          right={
            <Switch
              checked={showHidden()}
              onChange={() => toggleShowHidden()}
              accessibilityLabel={t("settings.hidden.title")}
              trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
              thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
            />
          }
        />
      </If>

      <If when={props.showCard("files", SETTINGS_KEYWORDS.fileTags)}>
        <SettingCard
          title={t("settings.fileTags.title")}
          description={t("settings.fileTags.desc")}
          right={
            <Switch
              checked={fileTagsEnabled()}
              onChange={({ checked }) => setFileTagsEnabled(checked)}
              accessibilityLabel={t("settings.fileTags.a11y")}
              trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
              thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
            />
          }
        />
      </If>

      <If when={props.showCard("files", SETTINGS_KEYWORDS.taskLimit)}>
        <SettingCard
          title={t("tasks.limit")}
          description={t("tasks.hint")}
          right={
            <View class="flex-row items-center gap-3">
              <IconButton
                icon="minus"
                variant="outline"
                disabled={taskLimit() <= MIN_TASKS}
                testID="tasks-decrease"
                accessibilityLabel={t("tasks.decrease")}
                onPress={() => setTaskLimit(taskLimit() - 1)}
              />
              <Text class="text-sm font-semibold">{taskLimit()}</Text>
              <IconButton
                icon="plus"
                variant="outline"
                disabled={taskLimit() >= MAX_TASKS}
                testID="tasks-increase"
                accessibilityLabel={t("tasks.increase")}
                onPress={() => setTaskLimit(taskLimit() + 1)}
              />
            </View>
          }
        />
      </If>

      <If when={props.showCard("files", SETTINGS_KEYWORDS.folderSizes)}>
        <SettingCard
          title={t("settings.folderSizes.title")}
          description={t("settings.folderSizes.desc")}
          right={
            <Switch
              checked={autoCalculateFolderSizes()}
              onChange={({ checked }) => setAutoCalculateFolderSizes(checked)}
              accessibilityLabel={t("settings.folderSizes.title")}
              trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
              thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
            />
          }
        />
      </If>

      <If when={props.showCard("files", SETTINGS_KEYWORDS.quickAccess)}>
        <SettingCard
          title={t("settings.quickAccess.title")}
          description={t("settings.quickAccess.desc")}
          right={
            <View class="flex-row items-center gap-2">
              <If when={quickAccessSyncStatus().length > 0}>
                <Badge label={quickAccessSyncStatus()} />
              </If>
              <Button
                label={
                  quickAccessSyncing()
                    ? t("settings.quickAccess.syncing")
                    : t("settings.quickAccess.syncNow")
                }
                icon="refresh-cw"
                variant="outline"
                size="sm"
                disabled={quickAccessSyncing()}
                accessibilityLabel={t("settings.quickAccess.a11y")}
                onPress={() => void syncWindowsQuickAccessNow()}
              />
            </View>
          }
        />
      </If>

      <If when={props.showCard("files", SETTINGS_KEYWORDS.pinnedMenu)}>
        <SettingCard
          title={t("settings.pinnedMenu.title")}
          description={t("settings.pinnedMenu.desc")}
          right={
            <If when={pinnedShellVerbs().length > 0}>
              <View class="flex-row items-center gap-2">
                <Badge label={`${pinnedShellVerbs().length}`} />
                <Button
                  label={t("common.clearAll")}
                  variant="ghost"
                  size="xs"
                  accessibilityLabel={t("settings.pinnedMenu.clearAllA11y")}
                  onPress={clearPinnedShellVerbs}
                />
              </View>
            </If>
          }
        >
          <If
            when={pinnedShellVerbs().length > 0}
            else={
              <Text class="text-xs text-muted-foreground">
                {t("settings.pinnedMenu.empty")}
              </Text>
            }
          >
            <View class="gap-1.5 border-t border-border pt-3">
              <Each of={pinnedShellVerbs()} key={(v) => v.key}>
                {(verb) => {
                  const canDrag = () => pinnedShellVerbs().length > 1;
                  const indicatorEdge = () =>
                    dropIndicator()?.key === verb().key ? dropIndicator()!.edge : null;
                  return (
                    <View
                      testID={`pinned-verb-row-${verb().key}`}
                      canDrop={(v) => isPinnedVerbDrag(v) && v.key !== verb().key}
                      onDragOver={({ y, height }) => {
                        const edge = y < height / 2 ? "before" : "after";
                        const cur = dropIndicator();
                        if (!cur || cur.key !== verb().key || cur.edge !== edge) {
                          dropIndicator.set({ key: verb().key, edge });
                        }
                      }}
                      onDragLeave={() => {
                        if (dropIndicator()?.key === verb().key) {
                          dropIndicator.set(null);
                        }
                      }}
                      onDrop={({ value, y, height }) => {
                        dropIndicator.set(null);
                        if (!isPinnedVerbDrag(value) || value.key === verb().key) return;
                        const list = pinnedShellVerbs();
                        const fromIdx = list.findIndex((item) => item.key === value.key);
                        const targetIdx = list.findIndex((item) => item.key === verb().key);
                        if (fromIdx === -1 || targetIdx === -1) return;
                        const edge = y < height / 2 ? "before" : "after";
                        const destIdx =
                          edge === "before"
                            ? fromIdx < targetIdx
                              ? targetIdx - 1
                              : targetIdx
                            : fromIdx < targetIdx
                              ? targetIdx
                              : targetIdx + 1;
                        reorderPinnedShellVerb(value.key, destIdx, true);
                      }}
                      class="relative h-9 flex-row items-center gap-2 rounded-(--radius) border border-border bg-card px-2 hover:bg-muted/60 data-drag-over:border-primary/60 data-drag-over:bg-accent/50"
                    >
                      <If when={indicatorEdge() === "before"}>
                        <View
                          style={{ pointerEvents: "none" }}
                          class="absolute -top-1 left-1 right-1 z-10 h-0.5 rounded-full bg-primary"
                        />
                      </If>
                      <If when={indicatorEdge() === "after"}>
                        <View
                          style={{ pointerEvents: "none" }}
                          class="absolute -bottom-1 left-1 right-1 z-10 h-0.5 rounded-full bg-primary"
                        />
                      </If>
                      <View
                        testID={`pinned-verb-drag-${verb().key}`}
                        focusable
                        accessibilityLabel={t("settings.pinnedMenu.dragA11y", { label: verb().label })}
                        dragValue={
                          canDrag()
                            ? ({ kind: "pinned-verb", key: verb().key } satisfies PinnedVerbDragPayload)
                            : undefined
                        }
                        dragPreview={
                          <View class="flex-row items-center gap-2 rounded-md border border-primary/50 bg-popover px-2.5 py-1.5 shadow-lg">
                            <Icon name="grip-vertical" size={13} tone="primary" />
                            <Text class="text-xs font-medium text-popover-foreground">
                              {verb().label}
                            </Text>
                          </View>
                        }
                        style={{ cursor: canDrag() ? "grab" : "default" }}
                        onKeyDown={(e) => {
                          if (e.key === "ArrowUp") {
                            movePinnedShellVerb(verb().key, "up");
                          } else if (e.key === "ArrowDown") {
                            movePinnedShellVerb(verb().key, "down");
                          }
                        }}
                        class="flex-1 min-w-0 h-full flex-row items-center gap-2 data-dragging:opacity-45 focus-visible:outline-none"
                      >
                        <View class="w-4 items-center justify-center opacity-60">
                          <Icon name="grip-vertical" size={14} tone="muted" />
                        </View>
                        <View class="w-4 items-center justify-center">
                          <If
                            when={verb().iconUri}
                            else={<Icon name="pin" size={13} tone="muted" />}
                          >
                            {(uri) => (
                              <Image
                                src={uri()}
                                accessibilityElementsHidden
                                class="object-contain"
                                style={{ width: 14, height: 14 }}
                              />
                            )}
                          </If>
                        </View>
                        <Text class="flex-1 truncate text-xs font-medium text-foreground">
                          {verb().label}
                        </Text>
                        <If when={verb().hasSubmenu}>
                          <Badge label={t("settings.pinnedMenu.submenu")} />
                        </If>
                      </View>
                      <IconButton
                        icon="pin-off"
                        size="xs"
                        accessibilityLabel={t("settings.pinnedMenu.unpinA11y", { label: verb().label })}
                        tooltip={t("settings.pinnedMenu.unpin")}
                        onPress={() => togglePinnedShellVerb(verb().key, verb().label)}
                      />
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>
        </SettingCard>
      </If>
    </>
  );
}
