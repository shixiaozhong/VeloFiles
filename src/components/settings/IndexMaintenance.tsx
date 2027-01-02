import { effect, signal, View } from "nsh";
import { QuickSearch } from "quick-search";
import { formatBytes } from "../../format";
import { t } from "../../i18n";
import {
  autoCalculateFolderSizes, enableBuiltInSearch, indexStatus, quickSearchEnabled, rebuildSearchIndex,
  indexServiceAction, refreshIndexMaintenance, runIndexServiceAction, serviceUpdating,
} from "../../store";
import { Icon, Text } from "../../ui";
import { FolderSizeIndicators, IndexServiceBadge } from "./IndexIndicators";
import { CompactButton } from "../../ui/Button";
import { formatIndexSummary, SettingCard } from "./settingsShared";

export function IndexMaintenance() {
  queueMicrotask(refreshIndexMaintenance);
  const used = signal<number | null>(null);
  const busy = signal(false);
  const confirm = signal(false);
  const failed = signal(false);
  const active = () => quickSearchEnabled() || autoCalculateFolderSizes();
  const locked = () => busy() || serviceUpdating();
  const setupProgress = () => {
    const action = indexServiceAction();
    return action && serviceUpdating() ? t(action.progress) : undefined;
  };
  async function cache(clear: boolean) {
    if (locked()) return;
    busy.set(true);
    failed.set(false);
    confirm.set(false);
    try {
      used.set(await QuickSearch.indexCacheBytes(clear));
    } catch {
      used.set(null);
      failed.set(true);
    } finally {
      busy.set(false);
    }
  }

  // Re-read once on opening, after setup, or when the service reconnects.
  // Wait for an outstanding cache operation instead of racing its response.
  let cacheConnected: boolean | undefined;
  effect(() => {
    if (serviceUpdating()) {
      cacheConnected = undefined;
      return;
    }
    const connected = indexStatus().serviceConnected;
    if (cacheConnected === connected || busy()) return;
    cacheConnected = connected;
    queueMicrotask(() => {
      if (cacheConnected === connected) void cache(false);
    });
  });

  return (
    <SettingCard
      title={t("launcher.indexStatus")}
      description={quickSearchEnabled() ? undefined : t("settings.launcher.legacyOff")}
      right={<IndexServiceBadge status={indexStatus()} progress={setupProgress()} />}
    >
      <If when={!quickSearchEnabled()}>
        <CompactButton
          testID="index-enable-built-in"
          accessibilityLabel={t("settings.launcher.enableBuiltIn")}
          onPress={enableBuiltInSearch}
          class="h-8 self-start justify-center border px-3"
        >
          <Text class="text-foreground">{t("settings.launcher.enableBuiltIn")}</Text>
        </CompactButton>
      </If>
      <View class="gap-2">
        <Text variant="detail" class="text-muted-foreground">
          {!quickSearchEnabled() ? t("launcher.searchOff")
            : indexStatus().state === "error" ? t("settings.launcher.summaryError") : formatIndexSummary()}
        </Text>
        <FolderSizeIndicators status={indexStatus()} enabled={autoCalculateFolderSizes()} />
        <Text variant="detail" class="text-muted-foreground">
          {failed() ? t("launcher.cacheFailed") : t("launcher.cacheUsage", {
            size: busy() || used() === null ? "…" : formatBytes(used() ?? 0),
          })}
        </Text>
        <If when={indexStatus().serviceConnected && indexStatus().mode !== "service" && indexStatus().state === "ready"}>
          <Text variant="detail" class="text-muted-foreground">{t("launcher.serviceWarming")}</Text>
        </If>
        <If when={serviceUpdating() ? null : indexServiceAction()}>
          {(action) => <Text variant="detail" class="text-muted-foreground">{t(action().hint)}</Text>}
        </If>
        <View class="flex-row flex-wrap gap-2">
          <CompactButton
            testID="index-rebuild"
            accessibilityLabel={t("launcher.rebuildIndex")}
            disabled={locked() || !active() || indexStatus().state === "indexing"}
            onPress={rebuildSearchIndex}
            class="h-8 min-w-[114px] flex-1 flex-row items-center justify-center gap-1.5 border px-3"
          >
            <Icon name="refresh-cw" size={13} tone="muted" />
            <Text class="text-foreground">{t("launcher.rebuildIndex")}</Text>
          </CompactButton>
          <CompactButton
            testID="index-clear"
            accessibilityLabel={t("launcher.clearCache")}
            disabled={locked() || !used()}
            onPress={() => confirm.set(!confirm())}
            class="h-8 min-w-[114px] flex-1 flex-row items-center justify-center gap-1.5 border px-3"
          >
            <Icon name="trash-2" size={13} tone="muted" />
            <Text class="text-foreground">{t("launcher.clearCache")}</Text>
          </CompactButton>
          <If when={indexServiceAction()}>
            {(action) => (
              <CompactButton
                testID="index-service-action"
                disabled={locked()}
                accessibilityLabel={t(action().label)}
                onPress={() => void runIndexServiceAction()}
                class="h-8 min-w-[130px] flex-1 flex-row items-center justify-center gap-1.5 border px-3"
              >
                <Icon name="shield" size={13} tone="muted" />
                <Text class="text-foreground">{t(action().label)}</Text>
              </CompactButton>
            )}
          </If>
        </View>
        <If when={confirm()}>
          <View class="flex-row items-center gap-3">
            <Text variant="detail" class="flex-1 text-muted-foreground">{t("launcher.clearHint")}</Text>
            <CompactButton testID="index-confirm" disabled={locked()} onPress={() => void cache(true)}
              accessibilityLabel={t("launcher.confirmClear")} class="h-8 justify-center border px-3">
              <Text class="text-destructive">{t("launcher.confirmClear")}</Text>
            </CompactButton>
            <CompactButton disabled={locked()} onPress={() => confirm.set(false)}
              accessibilityLabel={t("common.cancel")} class="h-8 justify-center px-2">
              <Text class="text-foreground">{t("common.cancel")}</Text>
            </CompactButton>
          </View>
        </If>
      </View>
    </SettingCard>
  );
}
