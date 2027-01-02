import { computed, platform, View } from "nsh";
import type { IndexStatus } from "quick-search";
import { alpha, toneColor, type Tone } from "shadcn-nsh/theme";
import { t } from "../../i18n";
import { Text } from "../../ui";
import { badgeStyle } from "../../ui/chrome";

type Indicator = { tone: Tone; label: string };

function serviceIndicator(status: IndexStatus, progress?: string): Indicator | null {
  // The last snapshot can describe the old service until setup finishes.
  if (progress) return { tone: "info", label: progress };
  if (status.state === "idle") return null;
  if (status.state === "error") {
    return { tone: "destructive", label: status.serviceConnected
      ? t("settings.launcher.serviceError") : t("settings.launcher.indexError") };
  }
  if (status.serviceUpdateAvailable) return { tone: "warning", label: t("settings.launcher.serviceUpdate") };
  if (status.resyncingVolumes?.length) {
    const drives = status.resyncingVolumes.map((root) => root.replace(/\\$/, "")).join(", ");
    return { tone: "info", label: t("settings.launcher.resyncing", { drives }) };
  }
  // During warm-up the local index may already be ready.
  if (status.state === "indexing" || (status.serviceConnected && status.mode !== "service")) {
    return { tone: "info", label: t("settings.launcher.indexing") };
  }
  if (status.serviceConnected) return { tone: "success", label: t("settings.launcher.serviceActive") };
  if (platform.os !== "windows") return null;
  return status.serviceInstalled
    ? { tone: "warning", label: t("settings.launcher.serviceDisconnected") }
    : { tone: "neutral", label: t("settings.launcher.serviceMissing") };
}

function StatusDot(props: { tone: Tone }) {
  return <View class="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: toneColor(props.tone) }} />;
}

export function IndexServiceBadge(props: { status: IndexStatus; progress?: string }) {
  const badge = computed(() => serviceIndicator(props.status, props.progress));
  return (
    <If when={badge()}>
      {(item) => (
        <View
          testID="index-service-status"
          style={badgeStyle(item().tone)}
          class="shrink-0 flex-row items-center gap-1.5 px-2 py-0.5"
        >
          <View
            class="h-3 w-3 items-center justify-center rounded-full"
            style={{ backgroundColor: alpha(toneColor(item().tone), 0.2) }}
          >
            <StatusDot tone={item().tone} />
          </View>
          <Text variant="caption" class="font-medium" style={{ color: toneColor(item().tone) }}>
            {item().label}
          </Text>
        </View>
      )}
    </If>
  );
}

function sizeIndicators(status: IndexStatus, enabled: boolean): Indicator[] {
  if (!enabled) return [{ tone: "neutral", label: t("launcher.sizeIndexOff") }];
  if (status.state === "idle" || status.state === "indexing") {
    return [{ tone: "info", label: t("launcher.sizeIndexBuilding") }];
  }
  const scan: Indicator = { tone: "warning", label: t("launcher.sizeIndexScan") };
  if (status.state === "error" || status.mode === "fallback" || !status.usnWatching) return [scan];
  const volumes = status.folderSizeIndex;
  if (!volumes) return [{ tone: "neutral", label: t("launcher.sizeIndexUnknown") }];

  const groups: Indicator[] = [];
  function add(tone: Tone, label: string, roots: string[]) {
    if (!roots.length) return;
    const drives = roots.map((root) => root.replace(/\\$/, "")).join(", ");
    groups.push({ tone, label: label + " (" + drives + ")" });
  }
  add("success", t("launcher.sizeIndexReady"), volumes.ready);
  add("info", t("launcher.sizeIndexBuilding"), volumes.building);
  add("neutral", t("launcher.sizeIndexPending"), volumes.pending);
  add(scan.tone, scan.label, volumes.scan);
  return groups.length ? groups : [scan];
}

export function FolderSizeIndicators(props: { status: IndexStatus; enabled: boolean }) {
  const groups = computed(() => sizeIndicators(props.status, props.enabled));
  return (
    <View class="flex-row flex-wrap items-center gap-x-3 gap-y-1">
      <Text variant="detail" class="text-muted-foreground">{t("launcher.sizeIndex")}</Text>
      <Each of={groups()} key={(group) => group.label}>
        {(group) => (
          <View class="min-w-0 shrink flex-row items-center gap-1.5">
            <StatusDot tone={group().tone} />
            <Text variant="detail" class="shrink text-muted-foreground">{group().label}</Text>
          </View>
        )}
      </Each>
    </View>
  );
}
