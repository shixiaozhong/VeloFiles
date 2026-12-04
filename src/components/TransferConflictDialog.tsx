import { effect, signal, Text, View } from "nsh";
import { Switch } from "nsh/base";
import type { FileEntry } from "explorer-fs";
import { fileIconForEntry, folderTitleFromPath, formatBytes, formatDate } from "../format";
import {
  cancelConflictPrompt,
  conflictPrompt,
  resolveConflictPrompt,
} from "../store";
import { Badge, Button, Dialog, Icon } from "../ui";

function EntryComparisonCard(props: {
  roleLabel: string;
  badgeText?: string;
  folderName: string;
  entry: FileEntry;
}) {
  const icon = () => fileIconForEntry(props.entry);
  const metaLine = () =>
    props.entry.isDir
      ? `Folder · Modified ${formatDate(props.entry.modifiedMs)}`
      : `${formatBytes(props.entry.size)} · Modified ${formatDate(props.entry.modifiedMs)}`;

  return (
    <View class="gap-1.5 rounded-lg border border-border bg-muted/40 p-3">
      <View class="flex-row items-center justify-between gap-2">
        <Text class="text-xs font-semibold text-foreground">{props.roleLabel}</Text>
        <View class="flex-row items-center gap-1.5">
          <If when={props.badgeText}>
            {(badge) => <Badge label={badge()} />}
          </If>
          <Text class="text-xs text-muted-foreground">in {props.folderName}</Text>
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
    return p ? `Destination already has “${p.source.name}”` : "";
  };

  const dialogDescription = () => {
    const p = conflictPrompt();
    if (!p) return undefined;
    const actionWord = p.kind === "move" ? "moving into" : "copying to";
    return `Choose how to resolve this conflict while ${actionWord} “${folderTitleFromPath(p.destDir)}”.`;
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
            label="Cancel"
            variant="ghost"
            size="md"
            testID="conflict-cancel"
            onPress={() => cancelConflictPrompt()}
          />
          <Button
            label="Skip"
            variant="secondary"
            size="md"
            testID="conflict-skip"
            onPress={() => resolveConflictPrompt("skip", applyAll())}
          />
          <Button
            label="Keep both"
            variant="secondary"
            size="md"
            testID="conflict-keep-both"
            onPress={() => resolveConflictPrompt("keepBoth", applyAll())}
          />
          <Button
            label="Overwrite"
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
            folderTitleFromPath(prompt().source.path.replace(/[\\/][^\\/]+$/, ""));
          const dstFolder = () => folderTitleFromPath(prompt().destDir);

          return (
            <View class="gap-3">
              <If when={prompt().totalConflicts > 1}>
                <View class="flex-row items-center justify-between">
                  <Badge
                    label={`Conflict ${prompt().conflictIndex} of ${prompt().totalConflicts}`}
                  />
                </View>
              </If>

              <EntryComparisonCard
                roleLabel="Incoming"
                badgeText={prompt().kind === "move" ? "Move" : "Copy"}
                folderName={srcParent()}
                entry={prompt().source}
              />

              <EntryComparisonCard
                roleLabel="Existing in destination"
                folderName={dstFolder()}
                entry={prompt().existing}
              />

              <If when={prompt().totalConflicts > 1}>
                <View class="flex-row items-center justify-between gap-3 pt-1">
                  <Text class="flex-1 text-xs text-foreground">
                    Apply to all {remaining()} remaining conflicts
                  </Text>
                  <Switch
                    checked={applyAll()}
                    onChange={({ checked }) => applyAll.set(checked)}
                    accessibilityLabel="Apply to all remaining conflicts"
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
