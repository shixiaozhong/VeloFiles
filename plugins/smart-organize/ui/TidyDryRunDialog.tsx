import { extension } from "./plugin";
import { folderTitleFromPath } from "../../../sdk/format";
import { colorScheme } from "nsh";
import { t } from "./i18n";
import {
  closeTidyDryRunDialog,
  commitTidyDryRunDialog,
  createTidyDryRunSelection,
  tidyDryRunDialog,
  type TidyPlanItem,
} from "./tidyRules";
// Dry-Run preview dialog showing every planned Auto-Tidy action before applying with atomic Ctrl+Z undo.
import { Scroll, View } from "nsh";
import { Button as BaseButton } from "nsh/base";

function formatRelativePath(destPath: string, folderPath: string): string {
  const normDest = destPath.replace(/\//g, "\\");
  const normBase = folderPath.replace(/\//g, "\\").replace(/\\+$/, "");
  if (extension.api.format.pathKey(normDest).startsWith(`${extension.api.format.pathKey(normBase)}\\`)) {
    return normDest.slice(normBase.length + 1);
  }
  return normDest;
}

function describeTarget(item: TidyPlanItem, folderPath: string): string {
  const parts: string[] = [];
  for (const { target } of item.steps) {
    if (target) parts.push(formatRelativePath(target, folderPath));
  }
  if (item.tagColors && item.tagColors.length > 0 && !item.willTrash) {
    parts.push(item.tagColors.map((c) => `+${t(`tags.${c}`)}`).join(" "));
  }
  if (item.willTrash) {
    parts.push(t("common.recycleBin"));
  }
  return parts.length > 0 ? `→ ${parts.join(" · ")}` : "";
}

export function TidyDryRunDialog() {
  const selectedIds = createTidyDryRunSelection();

  const dlg = () => tidyDryRunDialog();
  const plan = () => dlg()?.plan ?? null;
  const items = () => plan()?.items ?? [];
  const selectedCount = () => selectedIds().size;
  const executing = () => Boolean(dlg()?.executing);

  const toggleItem = (id: string) => {
    selectedIds.update((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAll = () => {
    selectedIds.set(new Set(items().filter((i) => !i.willSkip).map((i) => i.id)));
  };

  const deselectAll = () => {
    selectedIds.set(new Set());
  };

  return (
    <extension.ui.Dialog
      open={Boolean(dlg())}
      onOpenChange={(open) => {
        if (!open) closeTidyDryRunDialog();
      }}
      title={t("tidyRules.dryRun.title", {
        folder: dlg()?.folderPath ? folderTitleFromPath(dlg()!.folderPath) : "",
      })}
      description={t("tidyRules.dryRun.desc")}
      width={680}
      testID="tidy-dryrun-dialog"
      footer={
        <>
          <extension.ui.Button
            label={t("common.cancel")}
            variant="ghost"
            size="sm"
            disabled={executing()}
            onPress={closeTidyDryRunDialog}
          />
          <extension.ui.Button
            testID="tidy-dryrun-apply-btn"
            label={
              executing()
                ? t("common.working")
                : t("tidyRules.dryRun.applyBtn", { count: selectedCount() })
            }
            icon="sparkles"
            variant="primary"
            size="sm"
            disabled={executing() || Boolean(dlg()?.loading) || selectedCount() === 0}
            onPress={() => void commitTidyDryRunDialog(selectedIds())}
          />
        </>
      }
    >
      <View class="gap-3">
        <If when={dlg()?.loading}>
          <View class="items-center justify-center gap-2 py-10">
            <extension.ui.Icon name="loader-circle" size={18} tone="primary" class="animate-spin" />
            <extension.ui.Text variant="detail" class="text-muted-foreground">{t("tidyRules.dryRun.scanning")}</extension.ui.Text>
          </View>
        </If>

        <If when={dlg()?.error}>
          {(err) => (
            <View class="flex-row items-center gap-2 rounded-(--radius) border border-destructive/40 bg-destructive/10 px-3 py-2">
              <extension.ui.Icon name="alert-circle" size={14} tone="destructive" class="shrink-0" />
              <extension.ui.Text variant="detail" class="flex-1 text-destructive">{err()}</extension.ui.Text>
            </View>
          )}
        </If>

        <If when={!dlg()?.loading ? plan() : null}>
          {(p) => (
            <If
              when={p().items.length > 0}
              else={
                <View class="py-6">
                  <extension.ui.EmptyState
                    icon="sparkles"
                    title={t("tidyRules.dryRun.emptyTitle")}
                    description={t("tidyRules.dryRun.emptyDesc")}
                  />
                </View>
              }
            >
              <>
                {/* Top selection summary bar */}
                <View class="flex-row items-center justify-between gap-2 rounded-(--radius) border border-border bg-background/60 px-3 py-1.5">
                  <extension.ui.Text variant="detail" class="text-muted-foreground tabular-nums">
                    {t("tidyRules.dryRun.summary", {
                      selected: selectedCount(),
                      total: p().items.length,
                    })}
                  </extension.ui.Text>
                  <View class="flex-row items-center gap-1.5">
                    <extension.ui.Button
                      label={t("tidyRules.dryRun.selectAll")}
                      disabled={executing()}
                      variant="ghost"
                      size="xs"
                      onPress={selectAll}
                    />
                    <extension.ui.Button
                      label={t("tidyRules.dryRun.deselectAll")}
                      disabled={executing()}
                      variant="ghost"
                      size="xs"
                      onPress={deselectAll}
                    />
                  </View>
                </View>

                {/* Scrollable preview rows */}
                <Scroll class="max-h-[400px]" contentClass="gap-1 pr-1">
                  <Each of={p().items} key={(item) => item.id}>
                    {(item) => {
                      const checked = () => selectedIds().has(item().id);
                      const source = () => formatRelativePath(item().entry.path, p().folderPath);
                      const targetText = () => describeTarget(item(), p().folderPath);
                      return (
                        <BaseButton
                          testID={`tidy-plan-row-${source()}`}
                          disabled={executing() || item().willSkip}
                          selected={checked()}
                          accessibilityLabel={`${source()} ${targetText()}`}
                          onPress={() => toggleItem(item().id)}
                          style={extension.api.theme.rowShape()}
                          focusVisibleStyle={extension.api.theme.focusRing()}
                          class={`flex-row items-center gap-2.5 border px-2.5 py-2 ${extension.api.theme.checkedRow(checked())}`}
                        >
                          <extension.ui.RowCheckMark checked={checked()} />

                          <extension.ui.Icon
                            name={item().entry.isDir ? "folder" : "file"}
                            size={14}
                            tone={item().entry.isDir ? "folder" : "muted"}
                            class="shrink-0"
                          />

                          <View class="flex-1 min-w-0 gap-0.5">
                            <View class="min-w-0 flex-row items-center gap-2">
                              <extension.ui.TruncatedText
                                text={source()}
                                tooltipText={item().entry.path}
                                class="min-w-0 shrink truncate font-medium text-foreground"
                              />
                              <Each of={item().actions} key={(a, i) => `${a.kind}-${i}`}>
                                {(act) => (
                                  <extension.ui.Badge
                                    label={t(`tidyRules.actionKinds.${act().kind}`)}
                                    class="shrink-0"
                                  />
                                )}
                              </Each>
                              <If when={(item().tagColors?.length ?? 0) > 0}>
                                <Each of={item().tagColors ?? []} key={(c) => c}>
                                  {(color) => (
                                    <View
                                      style={{ backgroundColor: extension.api.tags.definition(color()).hex }}
                                      class="size-2.5 shrink-0 rounded-full"
                                    />
                                  )}
                                </Each>
                              </If>
                              <If when={item().conflict}>
                                <extension.ui.Text style={[extension.api.theme.badgeStyle("warning"), { color: colorScheme() === "dark" ? "#fce100" : "#9d5d00" }]} variant="caption" class="shrink-0 px-1.5 py-0.5 font-medium">
                                  {item().willSkip
                                    ? t("tidyRules.dryRun.conflictSkip")
                                    : t("tidyRules.dryRun.conflictExists")}
                                </extension.ui.Text>
                              </If>
                            </View>
                            <View class="min-w-0 flex-row items-center gap-2">
                              <extension.ui.TruncatedText
                                text={targetText()}
                                variant="caption" class="min-w-0 flex-1 truncate text-primary"
                              />
                              <extension.ui.Text variant="caption" class="shrink-0 text-muted-foreground">
                                {item().ruleName}
                              </extension.ui.Text>
                            </View>
                          </View>
                        </BaseButton>
                      );
                    }}
                  </Each>
                </Scroll>

                <extension.ui.Text variant="caption" class="text-muted-foreground">
                  {t("tidyRules.dryRun.undoHint")}
                </extension.ui.Text>
              </>
            </If>
          )}
        </If>
      </View>
    </extension.ui.Dialog>
  );
}
