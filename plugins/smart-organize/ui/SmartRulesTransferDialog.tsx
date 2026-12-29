import { extension } from "./plugin";
import { t } from "./i18n";
import {
  closeSmartRulesTransferDialog,
  exportSmartRulesJson,
  formatTidyActionSummary,
  importSmartRulesJson,
  previewImportAutoWatchConflicts,
  previewSmartRulesJson,
  smartRulesTransferDialog,
  tidyRules,
  type SmartRulesTransferScope,
} from "./tidyRules";
import { formatSmartCollectionSummary, smartCollectionDisplayName } from "../../../shared/rules/conditions";
import { smartCollections } from "./collectionTransfer";
import { tidyRuleDisplayName } from "./tidyTemplates";
// Modal dialog for exporting (single / selected / all) and importing Smart Collections & Auto-Tidy Rules.
import { cleanup, linkedSignal, resource, Scroll, View } from "nsh";
import { Button as BaseButton } from "nsh/base";

interface ExportSelectableItem {
  key: string;
  kind: "smart" | "tidy";
  id: string;
  name: string;
  subtitle: string;
}

export function SmartRulesTransferDialog() {
  const tab = linkedSignal<"export" | "import">(() => smartRulesTransferDialog()?.tab ?? "export");
  const scope = (): SmartRulesTransferScope => smartRulesTransferDialog()?.scope ?? "tidy";
  function resetOnOpen<T>(initial: T) {
    return linkedSignal<T>(() => {
      void smartRulesTransferDialog();
      return initial;
    });
  }
  const importText = resetOnOpen("");
  const importMode = resetOnOpen<"merge" | "replace">("merge");
  const copied = resetOnOpen(false);
  const importError = resetOnOpen<string | null>(null);

  const exportableItems = (): ExportSelectableItem[] => {
    const s = scope();
    const list: ExportSelectableItem[] = [];
    if (s === "smart" || s === "all") {
      for (const col of smartCollections()) {
        list.push({
          key: `smart:${col.id}`,
          kind: "smart",
          id: col.id,
          name: smartCollectionDisplayName(col),
          subtitle: formatSmartCollectionSummary(col),
        });
      }
    }
    if (s === "tidy" || s === "all") {
      for (const rule of tidyRules()) {
        list.push({
          key: `tidy:${rule.id}`,
          kind: "tidy",
          id: rule.id,
          name: tidyRuleDisplayName(rule),
          subtitle: formatTidyActionSummary(rule.action),
        });
      }
    }
    return list;
  };

  const selectedKeys = linkedSignal(() => {
    const dlg = smartRulesTransferDialog();
    if (!dlg) return new Set<string>();
    const items = exportableItems();
    const wanted = new Set(dlg.initialSelectedIds);
    return new Set(items.filter((it) => !wanted.size || wanted.has(it.id)).map((it) => it.key));
  });

  const toggleExportItem = (key: string) => {
    selectedKeys.update((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectAllExport = () => {
    selectedKeys.set(new Set(exportableItems().map((it) => it.key)));
  };

  const clearAllExport = () => {
    selectedKeys.set(new Set());
  };

  const selectedExportCount = () => {
    const keys = selectedKeys();
    return exportableItems().filter((it) => keys.has(it.key)).length;
  };

  const buildSelectedExportText = (): string => {
    const keys = selectedKeys();
    const items = exportableItems().filter((it) => keys.has(it.key));
    const collectionIds = items.filter((it) => it.kind === "smart").map((it) => it.id);
    const tidyRuleIds = items.filter((it) => it.kind === "tidy").map((it) => it.id);
    return exportSmartRulesJson({ collectionIds, tidyRuleIds });
  };

  const importing = resetOnOpen(false);
  const checked = resource(
    () => tab() === "import" && importText().trim() ? importText() : undefined,
    async (text) => ({ text, result: await previewSmartRulesJson(text) }),
  );
  const preview = () => {
    const last = checked();
    const result = last?.text === importText() ? last.result : {
      valid: false, tidyRules: [], collections: [], tidyRulesCount: 0, collectionsCount: 0, error: null,
    };
    if (scope() !== "tidy") return result;
    return {
      ...result,
      valid: result.tidyRulesCount > 0,
      collections: [],
      collectionsCount: 0,
      error: result.valid && !result.tidyRulesCount ? t("tidyRules.transfer.emptyBundle") : result.error,
    };
  };

  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => {
    if (copiedTimer !== undefined) {
      clearTimeout(copiedTimer);
      copiedTimer = undefined;
    }
  });

  const handleCopy = () => {
    if (selectedExportCount() === 0) return;
    void extension.api.clipboard.writeText(buildSelectedExportText());
    copied.set(true);
    if (copiedTimer !== undefined) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copiedTimer = undefined;
      copied.set(false);
    }, 1800);
  };

  const handleSaveToDownloads = () => {
    if (selectedExportCount() === 0) return;
    try {
      const downloads =
        extension.api.fs.quickAccess().find((q) => q.id === "downloads")?.path ?? extension.api.fs.homeDirectory();
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const dest = `${downloads.replace(/\\+$/, "")}\\velofiles-rules-${stamp}.json`;
      extension.api.fs.writeTextFile(dest, buildSelectedExportText());
      extension.api.window.notify(t("tidyRules.transfer.savedFile", { path: dest }), false, {
        tone: "success",
      });
    } catch (err) {
      extension.api.window.notify(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handlePasteClipboard = async () => {
    try {
      const clip = await extension.api.clipboard.readText();
      if (clip) {
        importText.set(clip);
        importError.set(null);
      }
    } catch {
      // Clipboard may be empty or non-text
    }
  };

  const importAutoWatchConflicts = () => {
    const dlg = smartRulesTransferDialog();
    const p = preview();
    if (!dlg || !p.valid || p.tidyRules.length === 0) return [];
    return previewImportAutoWatchConflicts(p.tidyRules, importMode(), dlg.scope);
  };

  const handleImport = async () => {
    if (importing()) return;
    const dlg = smartRulesTransferDialog();
    const p = preview();
    if (!dlg || !p.valid) {
      importError.set(p.error ?? t("tidyRules.transfer.invalidJson"));
      return;
    }
    const text = importText();
    const mode = importMode();
    const current = () => smartRulesTransferDialog() === dlg && tab() === "import" &&
      importText() === text && importMode() === mode;
    importing.set(true);
    try {
      const res = await importSmartRulesJson(text, mode, dlg.scope, current);
      if (!current()) return;
      closeSmartRulesTransferDialog();
      if (res.autoWatchDisabledCount > 0) {
        extension.api.window.notify(
          t("tidyRules.transfer.importSuccessAutoPaused", {
            rules: res.rulesImported,
            paused: res.autoWatchDisabledCount,
            names: res.autoWatchDisabledNames.join("、"),
          }),
          false,
          { tone: "warning", durationMs: 8000 },
        );
      } else {
        extension.api.window.notify(
          t("tidyRules.transfer.importSuccess", {
            rules: res.rulesImported,
          }),
          false,
          { tone: "success" },
        );
      }
    } catch (err) {
      if (current()) importError.set(err instanceof Error ? err.message : String(err));
    } finally {
      if (smartRulesTransferDialog() === dlg) importing.set(false);
    }
  };

  return (
    <extension.ui.Dialog
      open={Boolean(smartRulesTransferDialog())}
      onOpenChange={(open) => {
        if (!open) closeSmartRulesTransferDialog();
      }}
      title={t("tidyRules.transfer.title")}
      description={t("tidyRules.transfer.desc")}
      width={600}
      testID="smart-rules-transfer-dialog"
      footer={
        <>
          <extension.ui.Button
            label={t("common.close")}
            variant="ghost"
            size="sm"
            onPress={closeSmartRulesTransferDialog}
          />
          <If when={tab() === "export"}>
            <extension.ui.Button
              testID="rules-export-save-btn"
              label={t("tidyRules.transfer.saveToDownloads")}
              icon="download"
              variant="outline"
              size="sm"
              disabled={selectedExportCount() === 0}
              onPress={handleSaveToDownloads}
            />
            <extension.ui.Button
              testID="rules-export-copy-btn"
              label={copied() ? t("common.copied") : t("tidyRules.transfer.copyJson")}
              icon={copied() ? "check" : "copy"}
              variant="primary"
              size="sm"
              disabled={selectedExportCount() === 0}
              onPress={handleCopy}
            />
          </If>
          <If when={tab() === "import"}>
            <extension.ui.Button
              testID="rules-import-commit-btn"
              label={t("tidyRules.transfer.importAction")}
              icon="check"
              variant="primary"
              size="sm"
              disabled={importing() || !preview().valid}
              onPress={handleImport}
            />
          </If>
        </>
      }
    >
      <View class="gap-3">
        {/* Mode Switcher Tabs */}
        <View style={extension.api.theme.segmentTrack()} class="flex-row items-center gap-1 border border-transparent p-1">
          <extension.ui.CompactButton
            testID="rules-tab-export"
            selected={tab() === "export"}
            accessibilityLabel={t("tidyRules.transfer.exportTab")}
            onPress={() => tab.set("export")}
            kind="segment"
            class="h-7 flex-1 items-center justify-center"
          >
            <extension.ui.Text
              variant="control" class={`${
                tab() === "export" ? "font-semibold text-foreground" : "text-muted-foreground"
              }`}
            >
              {t("tidyRules.transfer.exportTab")}
            </extension.ui.Text>
          </extension.ui.CompactButton>
          <extension.ui.CompactButton
            testID="rules-tab-import"
            selected={tab() === "import"}
            accessibilityLabel={t("tidyRules.transfer.importTab")}
            onPress={() => tab.set("import")}
            kind="segment"
            class="h-7 flex-1 items-center justify-center"
          >
            <extension.ui.Text
              variant="control" class={`${
                tab() === "import" ? "font-semibold text-foreground" : "text-muted-foreground"
              }`}
            >
              {t("tidyRules.transfer.importTab")}
            </extension.ui.Text>
          </extension.ui.CompactButton>
        </View>

        {/* Export Tab: Selectable rule checklist (single / multi / all) */}
        <If when={tab() === "export"}>
          <View class="gap-2">
            <View class="flex-row items-center justify-between gap-2 rounded-(--radius) border border-border bg-background/60 px-3 py-1.5">
              <extension.ui.Text variant="detail" class="text-muted-foreground tabular-nums">
                {t("tidyRules.transfer.exportSelectedSummary", {
                  selected: selectedExportCount(),
                  total: exportableItems().length,
                })}
              </extension.ui.Text>
              <View class="flex-row items-center gap-1">
                <extension.ui.Button
                  testID="rules-export-select-all-btn"
                  label={t("tidyRules.dryRun.selectAll")}
                  variant="ghost"
                  size="xs"
                  onPress={selectAllExport}
                />
                <extension.ui.Button
                  testID="rules-export-clear-all-btn"
                  label={t("tidyRules.dryRun.deselectAll")}
                  variant="ghost"
                  size="xs"
                  onPress={clearAllExport}
                />
              </View>
            </View>

            <If
              when={exportableItems().length > 0}
              else={
                <extension.ui.Text variant="detail" class="py-6 text-center text-muted-foreground">
                  {t("tidyRules.transfer.noExportItems")}
                </extension.ui.Text>
              }
            >
              <Scroll class="max-h-[320px]" contentClass="gap-1.5 pr-1">
                <Each of={exportableItems()} key={(it) => it.key}>
                  {(item) => {
                    const checked = () => selectedKeys().has(item().key);
                    return (
                      <BaseButton
                        testID={`rules-export-row-${item().id}`}
                        selected={checked()}
                        accessibilityLabel={item().name}
                        onPress={() => toggleExportItem(item().key)}
                        style={extension.api.theme.rowShape()}
                        focusVisibleStyle={extension.api.theme.focusRing()}
                        class={`flex-row items-center gap-2.5 border px-2.5 py-2 ${extension.api.theme.checkedRow(checked())}`}
                      >
                        <extension.ui.RowCheckMark checked={checked()} />
                        <View class="flex-1 min-w-0 gap-0.5">
                          <View class="min-w-0 flex-row items-center gap-1.5">
                            <extension.ui.TruncatedText
                              text={item().name}
                              class="min-w-0 flex-1 truncate font-medium text-foreground"
                            />
                            <If when={scope() === "all"}>
                              <extension.ui.Badge
                                label={
                                  item().kind === "smart"
                                    ? t("sidebar.smartCollections")
                                    : t("settings.tidy.title")
                                }
                                class="shrink-0"
                              />
                            </If>
                          </View>
                          <extension.ui.TruncatedText
                            text={item().subtitle}
                            variant="caption" class="truncate text-muted-foreground"
                          />
                        </View>
                      </BaseButton>
                    );
                  }}
                </Each>
              </Scroll>
            </If>
          </View>
        </If>

        {/* Import Tab */}
        <If when={tab() === "import"}>
          <View class="gap-2.5">
            <View class="flex-row items-center justify-between gap-2">
              <extension.ui.Text variant="detail" class="text-muted-foreground">
                {t("tidyRules.transfer.pasteHint")}
              </extension.ui.Text>
              <extension.ui.Button
                label={t("tidyRules.transfer.pasteClipboard")}
                icon="clipboard-paste"
                variant="outline"
                size="xs"
                onPress={() => void handlePasteClipboard()}
              />
            </View>

            <extension.ui.Input
              testID="rules-import-input"
              multiline
              value={importText()}
              onChange={(val) => {
                importText.set(val);
                importError.set(null);
              }}
              placeholder={t("tidyRules.transfer.jsonPlaceholder")}
              accessibilityLabel={t("tidyRules.transfer.importTab")}
              class="h-32"
            />

            <View class="flex-row items-center gap-2">
              <extension.ui.Text variant="detail" class="text-muted-foreground">
                {t("tidyRules.transfer.importModeLabel")}:
              </extension.ui.Text>
              <View class="flex-row items-center gap-1.5">
                <extension.ui.CompactButton
                  testID="rules-import-merge-btn"
                  selected={importMode() === "merge"}
                  accessibilityLabel={t("tidyRules.transfer.modeMerge")}
                  onPress={() => importMode.set("merge")}
                  class="h-7 border px-2.5 items-center justify-center"
                >
                  <extension.ui.Text class="text-foreground">
                    {t("tidyRules.transfer.modeMerge")}
                  </extension.ui.Text>
                </extension.ui.CompactButton>
                <extension.ui.CompactButton
                  testID="rules-import-replace-btn"
                  selected={importMode() === "replace"}
                  accessibilityLabel={t("tidyRules.transfer.modeReplace")}
                  onPress={() => importMode.set("replace")}
                  class="h-7 border px-2.5 items-center justify-center"
                >
                  <extension.ui.Text class="text-foreground">
                    {t("tidyRules.transfer.modeReplace")}
                  </extension.ui.Text>
                </extension.ui.CompactButton>
              </View>
            </View>

            <If when={preview().valid}>
              <View class="gap-1.5 rounded-(--radius) border border-border bg-background/60 p-2.5">
                <View class="flex-row items-center gap-1.5">
                  <extension.ui.Icon name="check" size={13} tone="primary" />
                  <extension.ui.Text class="font-medium text-foreground">
                    {t("tidyRules.transfer.detectedSummary", {
                      rules: preview().tidyRulesCount,
                    })}
                  </extension.ui.Text>
                </View>
                <View class="flex-row flex-wrap gap-1">
                  <Each of={preview().collections} key={(c) => `c:${c.id}`}>
                    {(col) => <extension.ui.Badge label={smartCollectionDisplayName(col())} />}
                  </Each>
                  <Each of={preview().tidyRules} key={(r) => `r:${r.id}`}>
                    {(rule) => <extension.ui.Badge label={tidyRuleDisplayName(rule())} />}
                  </Each>
                </View>
                <If when={importAutoWatchConflicts().length > 0}>
                  <View style={extension.api.theme.rowShape()} class="mt-1 flex-row items-start gap-1.5 bg-muted/70 px-2 py-1.5">
                    <extension.ui.Icon name="alert-circle" size={13} tone="muted" class="mt-0.5 shrink-0" />
                    <extension.ui.Text variant="caption" class="flex-1 text-muted-foreground">
                      {t("tidyRules.transfer.importAutoWatchWarning", {
                        count: importAutoWatchConflicts().length,
                        names: importAutoWatchConflicts().join("、"),
                      })}
                    </extension.ui.Text>
                  </View>
                </If>
              </View>
            </If>

            <If when={importError() || preview().error}>
              <View class="flex-row items-center gap-2 rounded-(--radius) border border-destructive/40 bg-destructive/10 px-3 py-2">
                <extension.ui.Icon name="alert-circle" size={14} tone="destructive" />
                <extension.ui.Text variant="detail" class="flex-1 text-destructive">
                  {importError() ?? preview().error}
                </extension.ui.Text>
              </View>
            </If>
          </View>
        </If>
      </View>
    </extension.ui.Dialog>
  );
}
