import { extension } from "./plugin";
import { folderTitleFromPath } from "../../../sdk/format";
import { t } from "./i18n";
import {
  activeSmartConditions,
  formatSmartConditionSummary,
  smartCollectionDisplayName,
  type SmartCollection,
} from "../../../shared/rules/conditions";
import {
  duplicateSmartCollection,
  openCreateSmartCollectionDialog,
  openEditSmartCollectionDialog,
  requestDeleteSmartCollection,
  setSmartCollectionsDefaultRecursive,
  setSmartCollectionsMaxDepth,
  smartCollections,
  smartCollectionsDefaultRecursive,
  smartCollectionsMaxDepth,
} from "./smartCollections";
import { View } from "nsh";

export function createPanel() {

  const DEPTH_PRESETS = [1, 2, 3, 4] as const;

  function formatCollectionScopeBadge(col: SmartCollection): string {
    const names = col.roots.map((r) => folderTitleFromPath(r)).filter(Boolean);
    if (names.length === 0) return "";
    if (names.length === 1) return names[0];
    return `${names[0]} +${names.length - 1}`;
  }

  function formatCollectionConditionsLine(col: SmartCollection): string {
    const active = activeSmartConditions(col.conditions, col.selectConditions);
    if (active.length === 0) return t("smartCollections.allItems");
    const joiner = col.matchMode === "all" ? " · " : " / ";
    const head = active.slice(0, 2).map(formatSmartConditionSummary).join(joiner);
    return active.length > 2 ? `${head} +${active.length - 2}` : head;
  }

  return function SmartCollectionsPluginSettings() {
    return (
      <View testID="settings-smart-section" class="gap-4">
        <extension.ui.SettingCard
          title={t("settings.smart.defaultRecursiveTitle")}
          description={t("settings.smart.defaultRecursiveDesc")}
          right={
            <extension.ui.Switch
              testID="settings-smart-recursive-toggle"
              checked={smartCollectionsDefaultRecursive()}
              onCheckedChange={(checked) => setSmartCollectionsDefaultRecursive(checked)}
              accessibilityLabel={t("settings.smart.defaultRecursiveA11y")}
            />
          }
        >
          <If when={smartCollectionsDefaultRecursive()}>
            <View class="flex-row flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <extension.ui.Text variant="detail" class="font-medium text-muted-foreground">
                {t("settings.smart.defaultDepthLabel")}
              </extension.ui.Text>
              <View class="flex-row items-center gap-1.5">
                <Each of={DEPTH_PRESETS} key={(d) => d}>
                  {(d) => (
                    <extension.ui.OptionChip
                      label={t("settings.smart.depthOption", { depth: d() })}
                      a11y={t("settings.smart.depthOption", { depth: d() })}
                      selected={smartCollectionsMaxDepth() === d()}
                      onPress={() => setSmartCollectionsMaxDepth(d())}
                    />
                  )}
                </Each>
              </View>
            </View>
          </If>
        </extension.ui.SettingCard>

        <extension.ui.SettingCard
          title={t("settings.smart.manageTitle")}
          description={t("settings.smart.manageDesc")}
          right={
            <extension.ui.Button
              testID="settings-smart-new-btn"
              label={t("smartCollections.newCollection")}
              icon="plus"
              variant="outline"
              size="sm"
              onPress={() => openCreateSmartCollectionDialog()}
            />
          }
        >
          <View class="gap-3">
            <If
              when={smartCollections().length > 0}
              else={
                <extension.ui.Text variant="detail" class="text-muted-foreground">
                  {t("smartCollections.sidebarEmpty")}
                </extension.ui.Text>
              }
            >
              <View class="gap-1.5">
                <Each of={smartCollections()} key={(c) => c.id}>
                  {(col) => {
                    const scopeLabel = () => formatCollectionScopeBadge(col());
                    return (
                      <View
                        testID={`settings-smart-col-${col().id}`}
                        class="flex-row items-center gap-2.5 rounded-(--radius) border border-border bg-background/60 px-3 py-2"
                      >
                        <View class="size-7 shrink-0 items-center justify-center rounded-(--radius) bg-primary/10">
                          <extension.ui.Icon name={col().icon} size={14} tone="primary" />
                        </View>
                        <View class="flex-1 min-w-0 gap-0.5">
                          <View class="min-w-0 flex-row items-center gap-1.5">
                            <extension.ui.TruncatedText
                              text={smartCollectionDisplayName(col())}
                              class="min-w-0 shrink truncate font-medium text-foreground"
                            />
                            <If when={scopeLabel().length > 0}>
                              <extension.ui.Badge label={scopeLabel()} class="shrink-0" />
                            </If>
                          </View>
                          <extension.ui.TruncatedText
                            text={formatCollectionConditionsLine(col())}
                            variant="caption" class="truncate text-muted-foreground"
                          />
                        </View>
                        <View class="shrink-0 flex-row items-center gap-1">
                          <extension.ui.IconButton
                            testID={`settings-smart-dup-${col().id}`}
                            icon="copy"
                            size="xs"
                            tooltip={t("smartCollections.duplicate")}
                            accessibilityLabel={t("smartCollections.duplicate")}
                            onPress={() => duplicateSmartCollection(col().id)}
                          />
                          <extension.ui.IconButton
                            testID={`settings-smart-edit-${col().id}`}
                            icon="pencil"
                            size="xs"
                            tooltip={t("smartCollections.editRules")}
                            accessibilityLabel={t("smartCollections.editRules")}
                            onPress={() => openEditSmartCollectionDialog(col().id)}
                          />
                          <extension.ui.IconButton
                            testID={`settings-smart-del-${col().id}`}
                            icon="trash-2"
                            size="xs"
                            tooltip={t("common.delete")}
                            accessibilityLabel={t("common.delete")}
                            onPress={() => requestDeleteSmartCollection(col().id)}
                          />
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>

            <View class="flex-row flex-wrap items-center justify-end gap-2 pt-0.5">
              <extension.ui.Badge
                label={t("settings.smart.countBadge", {
                  count: smartCollections().length,
                })}
              />
            </View>
          </View>
        </extension.ui.SettingCard>
      </View>
    );
  };
}
