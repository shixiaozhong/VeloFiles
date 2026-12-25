import { focusRing, rowFeedback, rowShape, rowState } from "../../ui/chrome";
// Virtualized row items and scoped keyboard shortcut component for DiskTree analyzer.
import { keymap, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { CrowdedFolderItem, DiskChildItem, LargestFileItem } from "disk-tree";
import { formatBytes } from "../../format";
import { t } from "../../i18n";
import { ContextMenu, Icon, MenuItem, MenuSeparator, Text } from "../../ui";
import { itemIcon } from "./diskTreeHelpers";

export function DiskTreeKeymap(props: {
  onGoParent: () => void;
  onRescan: () => void;
  onOpenTerminal: () => void;
  onFocusFilter: () => void;
}) {
  keymap.bind(
    {
      backspace: () => props.onGoParent(),
      "alt+up": () => props.onGoParent(),
      f5: () => props.onRescan(),
      "mod+r": () => props.onRescan(),
      "mod+`": () => props.onOpenTerminal(),
      "mod+f": () => props.onFocusFilter(),
    },
    { when: "notEditing", overFocused: true },
  );
  return null;
}

export function DiskChildRow(props: {
  item: DiskChildItem;
  primaryStat: string;
  secondaryStat: string;
  barWidth: `${number}%`;
  barColor: string;
  highlighted: boolean;
  onPress: () => void;
  onDrill: () => void;
  onReveal: () => void;
  onOpenTerminal: () => void;
  onCopyPath: () => void;
  onTrash: () => void;
}) {
  return (
    <ContextMenu
      trigger={
        <BaseButton
          accessibilityLabel={
            props.item.isDir
              ? t("diskTree.drillIntoA11y", { name: props.item.name })
              : props.item.name
          }
          onPress={props.onPress}
          style={rowShape()}
          focusVisibleStyle={focusRing()}
          class={`gap-1 border px-2 py-1.5 ${
            rowState(props.highlighted, props.highlighted)
          }`}
        >
          <View class="flex-row items-center gap-2">
            <View
              style={{ backgroundColor: props.barColor }}
              class="size-2 shrink-0 rounded-full"
            />
            <Icon
              name={itemIcon(props.item.isDir, props.item.category)}
              size={14}
              tone={props.item.isDir ? "folder" : "muted"}
            />
            <Text class="flex-1 truncate font-medium text-foreground">
              {props.item.name}
            </Text>
            <Text variant="detail" class="shrink-0 text-foreground tabular-nums">
              {props.primaryStat}
            </Text>
            <Text variant="caption" class="w-12 shrink-0 text-right text-muted-foreground tabular-nums">
              {props.secondaryStat}
            </Text>
          </View>
          <View class="h-1.5 overflow-hidden rounded-full bg-muted">
            <View
              style={{ width: props.barWidth, backgroundColor: props.barColor }}
              class="h-full rounded-full"
            />
          </View>
        </BaseButton>
      }
    >
      <If when={props.item.isDir}>
        <MenuItem
          label={t("diskTree.drillIntoFolder")}
          icon="folder-open"
          onSelect={props.onDrill}
        />
      </If>
      <MenuItem
        label={t("diskTree.revealInApp")}
        icon="external-link"
        onSelect={props.onReveal}
      />
      <MenuItem
        label={t("diskTree.openInTerminal")}
        icon="terminal"
        onSelect={props.onOpenTerminal}
      />
      <MenuItem label={t("common.copyPath")} icon="copy" onSelect={props.onCopyPath} />
      <MenuSeparator />
      <MenuItem
        label={t("common.moveToRecycleBin")}
        icon="trash-2"
        destructive
        onSelect={props.onTrash}
      />
    </ContextMenu>
  );
}

export function DiskLargestRow(props: {
  file: LargestFileItem;
  barWidth: `${number}%`;
  barColor: string;
  onReveal: () => void;
  onOpenTerminal: () => void;
  onCopyPath: () => void;
  onTrash: () => void;
}) {
  return (
    <ContextMenu
      trigger={
        <BaseButton
          accessibilityLabel={props.file.name}
          onPress={props.onReveal}
          style={rowShape()}
          focusVisibleStyle={focusRing()}
          class={`gap-1 px-2 py-1.5 ${rowFeedback()}`}
        >
          <View class="flex-row items-center gap-2">
            <Icon name={itemIcon(false, props.file.category)} size={14} tone="muted" />
            <View class="flex-1 min-w-0">
              <Text class="truncate font-medium text-foreground">
                {props.file.name}
              </Text>
              <Text variant="caption" class="truncate text-muted-foreground">
                {props.file.parentPath}
              </Text>
            </View>
            <Text variant="detail" class="shrink-0 text-foreground tabular-nums">
              {formatBytes(props.file.size)}
            </Text>
          </View>
          <View class="h-1 overflow-hidden rounded-full bg-muted">
            <View
              style={{ width: props.barWidth, backgroundColor: props.barColor }}
              class="h-full rounded-full"
            />
          </View>
        </BaseButton>
      }
    >
      <MenuItem
        label={t("diskTree.revealInApp")}
        icon="external-link"
        onSelect={props.onReveal}
      />
      <MenuItem
        label={t("diskTree.openFolderInTerminal")}
        icon="terminal"
        onSelect={props.onOpenTerminal}
      />
      <MenuItem label={t("common.copyPath")} icon="copy" onSelect={props.onCopyPath} />
      <MenuSeparator />
      <MenuItem
        label={t("common.moveToRecycleBin")}
        icon="trash-2"
        destructive
        onSelect={props.onTrash}
      />
    </ContextMenu>
  );
}

export function DiskCrowdedFolderRow(props: {
  folder: CrowdedFolderItem;
  barWidth: `${number}%`;
  barColor: string;
  onDrill: () => void;
  onReveal: () => void;
  onOpenTerminal: () => void;
  onCopyPath: () => void;
  onTrash: () => void;
}) {
  return (
    <ContextMenu
      trigger={
        <BaseButton
          accessibilityLabel={props.folder.name}
          onPress={props.onDrill}
          style={rowShape()}
          focusVisibleStyle={focusRing()}
          class={`gap-1 px-2 py-1.5 ${rowFeedback()}`}
        >
          <View class="flex-row items-center gap-2">
            <Icon name="folder" size={14} tone="folder" />
            <View class="flex-1 min-w-0">
              <Text class="truncate font-medium text-foreground">
                {props.folder.name}
              </Text>
              <Text variant="caption" class="truncate text-muted-foreground">
                {props.folder.parentPath}
              </Text>
            </View>
            <View class="shrink-0 items-end">
              <Text variant="detail" class="text-foreground tabular-nums">
                {t("diskTree.filesCount", { count: props.folder.directFiles.toLocaleString() })}
              </Text>
              <Text variant="caption" class="text-muted-foreground tabular-nums">
                {formatBytes(props.folder.size)}
              </Text>
            </View>
          </View>
          <View class="h-1 overflow-hidden rounded-full bg-muted">
            <View
              style={{ width: props.barWidth, backgroundColor: props.barColor }}
              class="h-full rounded-full"
            />
          </View>
        </BaseButton>
      }
    >
      <MenuItem label={t("diskTree.drillIntoFolder")} icon="folder-open" onSelect={props.onDrill} />
      <MenuItem label={t("diskTree.revealInApp")} icon="external-link" onSelect={props.onReveal} />
      <MenuItem label={t("diskTree.openInTerminal")} icon="terminal" onSelect={props.onOpenTerminal} />
      <MenuItem label={t("common.copyPath")} icon="copy" onSelect={props.onCopyPath} />
      <MenuSeparator />
      <MenuItem
        label={t("common.moveToRecycleBin")}
        icon="trash-2"
        destructive
        onSelect={props.onTrash}
      />
    </ContextMenu>
  );
}
