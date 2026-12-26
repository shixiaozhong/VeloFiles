import { CompactButton } from "../../ui/Button";
import { rowShape } from "../../ui/chrome";
// Opt-in Folder Auto-Tidy Rules, Background Auto-Watch, Audit Log, and JSON I/O settings section.
import { View } from "nsh";
import { TidyDragHandle } from "../TidyDragHandle";
import { folderTitleFromPath, formatDate } from "../../format";
import { t } from "../../i18n";
import {
  clearTidyAuditLog,
  formatTidyRuleActionsSummary,
  openCreateTidyRuleDialog,
  openEditTidyRuleDialog,
  openSmartRulesTransferDialog,
  openTidyDryRunForRule,
  reorderTidyRule,
  requestDeleteTidyRule,
  rollbackTidyAuditEntry,
  setTidyAutoWatchDebounceSec,
  setTidyAutoWatchEnabled,
  setTidyAutoWatchNotify,
  setTidyBannerEnabled,
  stopTidyAutoWatch,
  tidyAuditLog,
  tidyAutoWatchDebounceSec,
  tidyAutoWatchEnabled,
  tidyAutoWatchNotify,
  tidyBannerEnabled,
  tidyRuleDisplayName,
  tidyRules,
  toggleTidyRuleAutoWatch,
  toggleTidyRuleEnabled,
} from "../../store";
import { Switch, Badge, Button, Icon, IconButton, Text, TooltipBubble, TruncatedText } from "../../ui";
import {
  OptionChip,
  SettingCard,
} from "./settingsShared";

const DEBOUNCE_PRESETS = [2, 4, 6, 10] as const;

export function SmartOrganizePluginSettings() {
  return (
    <View class="gap-4">
      <SettingCard
        title={t("settings.smart.tidyBannerTitle")}
        description={t("settings.smart.tidyBannerDesc")}
        right={
          <Switch
            testID="settings-tidy-banner-toggle"
            checked={tidyBannerEnabled()}
            onCheckedChange={(checked) => setTidyBannerEnabled(checked)}
            accessibilityLabel={t("settings.smart.tidyBannerA11y")}
          />
        }
      />

      <SettingCard
        title={t("settings.smart.autoWatchTitle")}
        description={t("settings.smart.autoWatchDesc")}
        right={
          <Switch
            testID="settings-tidy-autowatch-toggle"
            checked={tidyAutoWatchEnabled()}
            onCheckedChange={(checked) => {
              setTidyAutoWatchEnabled(checked);
              if (!checked) stopTidyAutoWatch();
            }}
            accessibilityLabel={t("settings.smart.autoWatchA11y")}
          />
        }
      >
        <If when={tidyAutoWatchEnabled()}>
          <View class="gap-2 border-t border-border pt-3">
            <Text variant="detail" class="font-medium text-muted-foreground">
              {t("settings.smart.autoWatchDebounceLabel")}
            </Text>
            <View class="flex-row flex-wrap gap-2">
              <Each of={DEBOUNCE_PRESETS} key={(sec) => sec}>
                {(sec) => (
                  <OptionChip
                    label={t("settings.smart.secondsOption", { secs: sec() })}
                    a11y={t("settings.smart.secondsOption", { secs: sec() })}
                    selected={tidyAutoWatchDebounceSec() === sec()}
                    onPress={() => setTidyAutoWatchDebounceSec(sec())}
                  />
                )}
              </Each>
            </View>
            <Text variant="caption" class="text-muted-foreground">
              {t("settings.smart.autoWatchSafetyHint")}
            </Text>
            <View class="flex-row items-center justify-between gap-3 border-t border-border/60 pt-2.5">
              <View class="min-w-0 flex-1 gap-0.5">
                <Text class="font-medium text-foreground">
                  {t("settings.smart.autoWatchNotifyLabel")}
                </Text>
                <Text variant="caption" class="text-muted-foreground">
                  {t("settings.smart.autoWatchNotifyHint")}
                </Text>
              </View>
              <Switch size="sm"
                testID="settings-tidy-autowatch-notify-toggle"
                checked={tidyAutoWatchNotify()}
                onCheckedChange={(checked) => setTidyAutoWatchNotify(checked)}
                accessibilityLabel={t("settings.smart.autoWatchNotifyLabel")}
              />
            </View>
          </View>
        </If>
      </SettingCard>

      <SettingCard
        title={t("settings.smart.tidyRulesTitle")}
        description={t("settings.smart.tidyRulesDesc")}
        right={
          <Button
            testID="settings-tidy-new-btn"
            label={t("tidyRules.newRule")}
            icon="plus"
            variant="outline"
            size="sm"
            onPress={() => openCreateTidyRuleDialog()}
          />
        }
      >
        <View class="gap-3">
          <If
            when={tidyRules().length > 0}
            else={
              <Text variant="detail" class="text-muted-foreground">
                {t("settings.smart.tidyRulesEmpty")}
              </Text>
            }
          >
            <View class="gap-1.5">
              <Each of={tidyRules()} key={(r) => r.id}>
                {(rule, idx) => {
                  return (
                    <View
                      testID={`settings-tidy-rule-${rule().id}`}
                      style={rowShape()}
                      class="relative h-14 flex-row items-center gap-2 border border-border bg-background/60 px-2.5"
                    >
                      <If when={tidyRules().length > 1}>
                        <TidyDragHandle
                          kind="tidy-rule"
                          id={rule().id}
                          index={idx()}
                          label={tidyRuleDisplayName(rule())}
                          testID={`settings-tidy-drag-${rule().id}`}
                          accessibilityLabel={t("tidyRules.dragRuleA11y", { name: tidyRuleDisplayName(rule()) })}
                          reorder={reorderTidyRule}
                        />
                      </If>
                      <Switch
                        checked={rule().enabled}
                        onCheckedChange={(checked) => toggleTidyRuleEnabled(rule().id, checked)}
                        accessibilityLabel={tidyRuleDisplayName(rule())}
                      />
                      <View class="flex-1 min-w-0 gap-0.5">
                        <View class="min-w-0 flex-row items-center gap-1.5">
                          <TruncatedText
                            text={tidyRuleDisplayName(rule())}
                            variant="control" class={`min-w-0 shrink truncate font-medium ${
                              rule().enabled ? "text-foreground" : "text-muted-foreground"
                            }`}
                          />
                          <Badge
                            label={folderTitleFromPath(rule().targetFolder)}
                            class="shrink-0"
                          />
                          <If when={tidyAutoWatchEnabled() && rule().autoWatch}>
                            <Badge
                              label={t("tidyRules.autoWatchBadge")}
                              class="shrink-0"
                            />
                          </If>
                        </View>
                        <TruncatedText
                          text={formatTidyRuleActionsSummary(rule())}
                          variant="caption" class="truncate text-muted-foreground"
                        />
                      </View>
                      <View class="shrink-0 flex-row items-center gap-1">
                        <If when={tidyAutoWatchEnabled()}>
                          <CompactButton
                            testID={`settings-tidy-autowatch-rule-${rule().id}`}
                            selected={Boolean(rule().autoWatch)}
                            tooltip={
                              <TooltipBubble
                                label={
                                  rule().autoWatch
                                    ? t("tidyRules.disableRuleAutoWatch")
                                    : t("tidyRules.enableRuleAutoWatch")
                                }
                              />
                            }
                            accessibilityLabel={
                              rule().autoWatch
                                ? t("tidyRules.disableRuleAutoWatch")
                                : t("tidyRules.enableRuleAutoWatch")
                            }
                            onPress={() => toggleTidyRuleAutoWatch(rule().id, !rule().autoWatch)}
                            class="size-6 items-center justify-center"
                          >
                            <Icon
                              name="zap"
                              size={13}
                              tone={rule().autoWatch ? "primary" : "muted"}
                            />
                          </CompactButton>
                        </If>
                        <IconButton
                          icon="eye"
                          size="xs"
                          tooltip={t("tidyRules.previewPlan")}
                          accessibilityLabel={t("tidyRules.previewPlan")}
                          onPress={() => void openTidyDryRunForRule(rule().id)}
                        />
                        <IconButton
                          testID={`settings-tidy-edit-${rule().id}`}
                          icon="pencil"
                          size="xs"
                          tooltip={t("tidyRules.editRule")}
                          accessibilityLabel={t("tidyRules.editRule")}
                          onPress={() => openEditTidyRuleDialog(rule().id)}
                        />
                        <IconButton
                          testID={`settings-tidy-del-${rule().id}`}
                          icon="trash-2"
                          size="xs"
                          tooltip={t("common.delete")}
                          accessibilityLabel={t("common.delete")}
                          onPress={() => requestDeleteTidyRule(rule().id)}
                        />
                      </View>
                    </View>
                  );
                }}
              </Each>
            </View>
            <If when={tidyRules().length > 1}>
              <Text variant="caption" class="text-muted-foreground">
                {t("settings.smart.tidyRulesOrderHint")}
              </Text>
            </If>
          </If>

          <View class="flex-row flex-wrap items-center justify-between gap-2 pt-0.5">
            <View class="flex-row flex-wrap items-center gap-2">
              <Button
                testID="settings-rules-export-btn"
                label={t("tidyRules.transfer.exportBtn")}
                icon="external-link"
                variant="outline"
                size="sm"
                onPress={() => openSmartRulesTransferDialog("export", { scope: "tidy" })}
              />
              <Button
                testID="settings-rules-import-btn"
                label={t("tidyRules.transfer.importBtn")}
                icon="folder-input"
                variant="outline"
                size="sm"
                onPress={() => openSmartRulesTransferDialog("import", { scope: "tidy" })}
              />
            </View>
            <Badge
              label={t("settings.smart.tidyRulesCount", {
                count: tidyRules().length,
              })}
            />
          </View>
        </View>
      </SettingCard>

      <SettingCard
        title={t("settings.smart.auditTitle")}
        description={t("settings.smart.auditDesc")}
        right={
          tidyAuditLog().length > 0 ? (
            <Button
              testID="settings-tidy-clear-audit-btn"
              label={t("common.clearAll")}
              variant="ghost"
              size="xs"
              onPress={clearTidyAuditLog}
            />
          ) : undefined
        }
      >
        <If
          when={tidyAuditLog().length > 0}
          else={
            <Text variant="detail" class="text-muted-foreground">
              {t("settings.smart.auditEmpty")}
            </Text>
          }
        >
          <View class="gap-1.5">
            <Each of={tidyAuditLog().slice(0, 10)} key={(log) => log.id}>
              {(log) => {
                const canRollback = () =>
                  !log().rolledBack &&
                  (log().pairs.length > 0 || (log().tagOps?.length ?? 0) > 0);
                return (
                  <View
                    testID={`settings-audit-row-${log().id}`}
                    class="flex-row items-center justify-between gap-2 rounded-(--radius) border border-border bg-background/60 px-3 py-2"
                  >
                    <View class="flex-1 min-w-0 gap-0.5">
                      <View class="min-w-0 flex-row items-center gap-1.5">
                        <Badge
                          label={
                            log().trigger === "auto"
                              ? t("tidyRules.triggerAuto")
                              : t("tidyRules.triggerManual")
                          }
                          class="shrink-0"
                        />
                        <TruncatedText
                          text={t("tidyRules.auditRowSummary", {
                            count: log().appliedCount,
                            folder: folderTitleFromPath(log().folderPath),
                          })}
                          class="min-w-0 flex-1 truncate font-medium text-foreground"
                        />
                      </View>
                      <Text variant="caption" class="truncate text-muted-foreground tabular-nums">
                        {formatDate(log().timestampMs)}
                        {log().ruleNames.length > 0 ? ` · ${log().ruleNames.join(", ")}` : ""}
                      </Text>
                    </View>
                    <If
                      when={canRollback()}
                      else={
                        <If when={log().rolledBack}>
                          <Badge label={t("tidyRules.rolledBackBadge")} class="shrink-0" />
                        </If>
                      }
                    >
                      <Button
                        testID={`settings-audit-rollback-${log().id}`}
                        label={t("tidyRules.rollbackBtn")}
                        icon="undo-2"
                        variant="outline"
                        size="xs"
                        onPress={() => void rollbackTidyAuditEntry(log().id)}
                      />
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </SettingCard>
    </View>
  );
}
