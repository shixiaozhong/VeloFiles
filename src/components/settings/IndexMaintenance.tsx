import { signal, View } from "nsh";
import { QuickSearch } from "quick-search";
import { formatBytes } from "../../format";
import { t } from "../../i18n";
import {
  autoCalculateFolderSizes, indexStatus, quickSearchEnabled, rebuildSearchIndex,
  repairIndexService, serviceUpdating,
} from "../../store";
import { Badge, Icon, Text } from "../../ui";
import { CompactButton } from "../../ui/Button";
import { formatIndexSummary } from "./settingsShared";

export function IndexMaintenance() {
  const expanded = signal(false);
  const used = signal<number | null>(null);
  const busy = signal(false);
  const confirm = signal(false);
  const failed = signal(false);
  const active = () => quickSearchEnabled() || autoCalculateFolderSizes();
  const offline = () => {
    const status = indexStatus();
    return active() && status.serviceInstalled && !status.serviceConnected &&
      !status.serviceUpdateAvailable && status.state === "ready";
  };
  const locked = () => busy() || serviceUpdating();
  const summary = () => {
    if (!active()) return t("common.disabled");
    if (!quickSearchEnabled() && indexStatus().state === "ready") {
      return t(indexStatus().usnWatching ? "launcher.sizesOnly" : "launcher.recursive");
    }
    return formatIndexSummary();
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

  return (
    <View class="gap-3 border-t border-border pt-3">
      <CompactButton
        testID="index-advanced"
        accessibilityLabel={t("launcher.maintenance")}
        onPress={() => {
          expanded.set(!expanded());
          confirm.set(false);
          if (expanded()) void cache(false);
        }}
        class="h-8 flex-row items-center gap-2 px-2"
      >
        <Icon name={expanded() ? "chevron-down" : "chevron-right"} size={14} tone="muted" />
        <Text class="flex-1 text-foreground">{t("launcher.maintenance")}</Text>
        <If when={indexStatus().serviceConnected}>
          <Badge label={t("settings.launcher.serviceActive")} />
        </If>
      </CompactButton>
      <If when={expanded()}>
        <View class="gap-2">
          <Text variant="detail" class="text-muted-foreground">{summary()}</Text>
          <Text variant="detail" class="text-muted-foreground">
            {failed() ? t("launcher.cacheFailed") : t("launcher.cacheUsage", {
              size: busy() || used() === null ? "…" : formatBytes(used() ?? 0),
            })}
          </Text>
          <If when={offline()}>
            <Text variant="detail" class="text-muted-foreground">{t("launcher.offline")}</Text>
          </If>
          <If when={indexStatus().serviceUpdateAvailable}>
            <Text variant="detail" class="text-muted-foreground">{t("launcher.repairHint")}</Text>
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
              disabled={locked() || used() === 0}
              onPress={() => confirm.set(!confirm())}
              class="h-8 min-w-[114px] flex-1 flex-row items-center justify-center gap-1.5 border px-3"
            >
              <Icon name="trash-2" size={13} tone="muted" />
              <Text class="text-foreground">{t("launcher.clearCache")}</Text>
            </CompactButton>
            <CompactButton
              testID="index-repair"
              disabled={locked()}
              accessibilityLabel={t("launcher.repair")}
              onPress={repairIndexService}
              class="h-8 min-w-[130px] flex-1 flex-row items-center justify-center gap-1.5 border px-3"
            >
              <Icon name="shield" size={13} tone="muted" />
              <Text class="text-foreground">{t(serviceUpdating() ? "launcher.repairing" : "launcher.repair")}</Text>
            </CompactButton>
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
      </If>
    </View>
  );
}
