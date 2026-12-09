import { effect, signal, View } from "nsh";
import { Switch } from "nsh/base";
import type { FileEntry } from "explorer-fs";
import { fileIconForEntry, folderTitleFromPath, formatBytes, formatDate } from "../format";
import { t } from "../i18n";
import {
  cancelConflictPrompt,
  conflictPrompt,
  resolveConflictPrompt,
} from "../store";
import { Badge, Button, Dialog, Icon, Text } from "../ui";

function EntryComparisonCard(props: {
  roleLabel: string;
  badgeText?: string;
  folderName: string;
  entry: FileEntry;
}) {
  const icon = () => fileIconForEntry(props.entry);
  const metaLine = () =>
    props.entry.isDir
      ? t("conflict.folderMeta", { date: formatDate(props.entry.modifiedMs) })
      : t("conflict.fileMeta", {
          size: formatBytes(props.entry.size),
          date: formatDate(props.entry.modifiedMs),
        });

  return (
    <View class="gap-1.5 rounded-lg border border-border bg-muted/40 p-3">
      <View class="flex-row items-center justify-between gap-2">
        <Text class="text-xs font-semibold text-foreground">{props.roleLabel}</Text>
        <View class="flex-row items-center gap-1.5">
          <If when={props.badgeText}>
            {(badge) => <Badge label={badge()} />}
          </If>
          <Text class="text-xs text-muted-foreground">
            {t("conflict.inFolder", { folder: props.folderName })}
          </Text>
        </View>
      </View>
      <View class="flex-row items-center gap-2.5">
        <Icon name={icon().name} size={18} tone={icon().tone} />
        <View class="flex-1 min-w-0 gap-0.5">
          <Text class="truncate text-sm font-medium text-foreground">{props.entry.name}</Text>
          <Text class="truncate text-xs text-muted-foreground tabular-nums">{metaLine()}</Text>
        </View>
      </View>
    </View>
  );
}

/** Modal conflict resolution dialog shown when copying or moving collides with an existing entry. */
export function TransferConflictDialog() {
  const applyAll = signal(false);

  effect(() => {
    conflictPrompt();
    applyAll.set(false);
  });

  const dialogTitle = () => {
    const p = conflictPrompt();
    return p ? t("conflict.title", { name: p.source.name }) : "";
  };

  const dialogDescription = () => {
    const p = conflictPrompt();
    if (!p) return undefined;
    const folder = folderTitleFromPath(p.destDir);
    if (p.kind === "extract") {
      return t("conflict.descExtract", { folder });
    }
    return p.kind === "move"
      ? t("conflict.descMove", { folder })
      : t("conflict.descCopy", { folder });
  };

  return (
    <Dialog
      open={conflictPrompt() !== null}
      onOpenChange={(open) => {
        if (!open) cancelConflictPrompt();
      }}
      title={dialogTitle()}
      description={dialogDescription()}
      class="w-[460px]"
      testID="transfer-conflict-dialog"
      footer={
        <>
          <Button
            label={t("common.cancel")}
            variant="ghost"
            size="md"
            testID="conflict-cancel"
            onPress={() => cancelConflictPrompt()}
          />
          <Button
            label={t("conflict.skip")}
            variant="secondary"
            size="md"
            testID="conflict-skip"
            onPress={() => resolveConflictPrompt("skip", applyAll())}
          />
          <Button
            label={t("conflict.keepBoth")}
            variant="secondary"
            size="md"
            testID="conflict-keep-both"
            onPress={() => resolveConflictPrompt("keepBoth", applyAll())}
          />
          <Button
            label={t("conflict.overwrite")}
            variant="danger"
            size="md"
            testID="conflict-overwrite"
            onPress={() => resolveConflictPrompt("overwrite", applyAll())}
          />
        </>
      }
    >
      <If when={conflictPrompt()}>
        {(prompt) => {
          const remaining = () =>
            prompt().totalConflicts - prompt().conflictIndex + 1;
          const srcParent = () =>
            prompt().sourceFolderLabel ??
            folderTitleFromPath(prompt().source.path.replace(/[\\/][^\\/]+$/, ""));
          const dstFolder = () =>
            prompt().destFolderLabel ?? folderTitleFromPath(prompt().destDir);
          const roleBadge = () =>
            prompt().kind === "extract"
              ? t("conflict.extractBadge")
              : prompt().kind === "move"
                ? t("conflict.moveBadge")
                : t("conflict.copyBadge");

          return (
            <View class="gap-3">
              <If when={prompt().totalConflicts > 1}>
                <View class="flex-row items-center justify-between">
                  <Badge
                    label={t("conflict.conflictOf", {
                      current: prompt().conflictIndex,
                      total: prompt().totalConflicts,
                    })}
                  />
                </View>
              </If>

              <EntryComparisonCard
                roleLabel={t("conflict.incoming")}
                badgeText={roleBadge()}
                folderName={srcParent()}
                entry={prompt().source}
              />

              <EntryComparisonCard
                roleLabel={t("conflict.existing")}
                folderName={dstFolder()}
                entry={prompt().existing}
              />

              <If when={prompt().totalConflicts > 1}>
                <View class="flex-row items-center justify-between gap-3 pt-1">
                  <Text class="flex-1 text-xs text-foreground">
                    {t("conflict.applyAll", { count: remaining() })}
                  </Text>
                  <Switch
                    checked={applyAll()}
                    onChange={({ checked }) => applyAll.set(checked)}
                    accessibilityLabel={t("conflict.applyAllA11y")}
                    trackClass="w-10 rounded-full bg-muted p-0.5 transition-colors checked:bg-primary"
                    thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                  />
                </View>
              </If>
            </View>
          );
        }}
      </If>
    </Dialog>
  );
}
