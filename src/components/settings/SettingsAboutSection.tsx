// About section (application identity, Argus-style grouped update controls, and index service updates).
import { cleanup, Clipboard, Image, Notifications, signal, View } from "nsh";
import { Button as BaseButton, Switch } from "nsh/base";
import { OsShell } from "os-shell";
import appIcon from "../../../assets/icon.png";
import nshManifest from "../../../nsh.json";
import { formatBytes } from "../../format";
import { t } from "../../i18n";
import { getLogDirPath } from "../../logger";
import {
  applyUpdateNow,
  applyUpdateOnQuit,
  autoCheckUpdates,
  autoDownloadUpdates,
  availableUpdate,
  BUILTIN_UPDATE_PROXIES,
  cancelUpdateDownload,
  checkUpdatesManually,
  downloadAvailableUpdate,
  indexStatus,
  installIndexService,
  installQueuedOnQuit,
  lastUpdateCheckAt,
  lastUpdateCheckSource,
  normalizeUpdateProxyBase,
  notifyOnUpdate,
  openAvailableReleaseNotes,
  openCurrentReleaseNotes,
  openNewTab,
  openOnboardingModal,
  openUpdateDownloadPage,
  serviceUpdating,
  setAutoCheckUpdates,
  setAutoDownloadUpdates,
  setNotifyOnUpdate,
  setShowReleaseNotesAfterUpdate,
  setUpdateCustomProxyUrl,
  setUpdateProxyPreset,
  setUpdateRouteMode,
  showReleaseNotesAfterUpdate,
  syncAutoCheckUpdatesSchedule,
  updateCancelling,
  updateCustomProxyUrl,
  updateError,
  updateProgress,
  updateProgressPercent,
  updateProxyPreset,
  updateRouteMode,
  updateStatus,
  type UpdateProxyPreset,
  type UpdateRouteMode,
} from "../../store";
import {
  Badge,
  Button,
  Icon,
  Input,
  Menu,
  MenuItem,
  MOTION_CLASSES,
  Text,
  type IconName,
} from "../../ui";
import {
  ABOUT_KEYWORDS,
  formatIndexSummary,
  formatPlatformName,
  SettingGroupRow,
  type ShowCardFn,
} from "./settingsShared";

const GITHUB_REPO_URL = "https://github.com/shixiaozhong/VeloFiles";

const SWITCH_TRACK_CLASS =
  "w-10 rounded-full border border-input bg-muted p-0.5 checked:border-primary checked:bg-primary";
const SWITCH_THUMB_CLASS =
  "size-4 rounded-full bg-foreground/80 shadow-xs transition-transform checked:translate-x-5 checked:bg-primary-foreground";

const UPDATE_ROUTE_OPTIONS: { id: UpdateRouteMode; label: () => string }[] = [
  { id: "auto", label: () => t("settings.about.updateRouteAuto") },
  { id: "github", label: () => t("settings.about.updateRouteGithub") },
  { id: "proxy", label: () => t("settings.about.updateRouteProxy") },
];

const UPDATE_PROXY_OPTIONS: { id: UpdateProxyPreset; label: () => string }[] = [
  ...BUILTIN_UPDATE_PROXIES.map((host) => ({ id: host as UpdateProxyPreset, label: () => host })),
  { id: "custom", label: () => t("settings.about.updateProxyCustom") },
];

function formatLastCheckedTime(ms: number): string {
  const d = new Date(ms);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function SettingsAboutSection(props: { showCard: ShowCardFn; cpuCount: number }) {
  const copiedAboutInfo = signal(false);
  let copiedInfoTimer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    if (copiedInfoTimer !== null) clearTimeout(copiedInfoTimer);
  });

  const copyAboutInfo = () => {
    const logDir = getLogDirPath();
    const lines = [
      `${nshManifest.name} v${nshManifest.version}`,
      `App ID: ${nshManifest.id}`,
      `Platform: ${formatPlatformName()}`,
      `CPU: ${props.cpuCount} logical cores`,
      `Search Index: ${formatIndexSummary()}`,
      ...(logDir ? [`Logs: ${logDir}`] : []),
    ].join("\n");
    void Clipboard.writeText(lines);
    copiedAboutInfo.set(true);
    if (copiedInfoTimer !== null) clearTimeout(copiedInfoTimer);
    copiedInfoTimer = setTimeout(() => {
      copiedAboutInfo.set(false);
      copiedInfoTimer = null;
    }, 2000);
  };

  const isBusyCheckingOrDownloading = () =>
    updateStatus() === "checking" || updateStatus() === "downloading";

  const checkButtonLabel = () => {
    const st = updateStatus();
    if (st === "checking") return t("settings.about.updateChecking");
    if (st === "downloading") return t("settings.about.updateDownloading");
    return t("settings.about.updateCheckBtn");
  };

  const statusHeadline = () => {
    const st = updateStatus();
    if (st === "checking") return t("settings.about.updateChecking");
    if (st === "available") {
      return t("settings.about.updateAvailable", { version: availableUpdate()?.version ?? "" });
    }
    if (st === "downloading") {
      return t("settings.about.updateDownloadingVersion", {
        version: availableUpdate()?.version ?? "",
      });
    }
    if (st === "ready") {
      return installQueuedOnQuit()
        ? t("settings.about.updateQueuedOnQuit", { version: availableUpdate()?.version ?? "" })
        : t("settings.about.updateReady", { version: availableUpdate()?.version ?? "" });
    }
    if (st === "error") return t("settings.about.updateErrorTitle");
    return t("settings.about.updateUpToDateTitle");
  };

  const statusIcon = (): IconName => {
    const st = updateStatus();
    if (st === "checking") return "refresh-cw";
    if (st === "error") return "alert-circle";
    if (st === "ready" || st === "up-to-date") return "check";
    return "download";
  };

  const downloadProgressText = () => {
    const prog = updateProgress();
    if (!prog) return t("settings.about.updateDownloading");
    const pct = updateProgressPercent();
    if (prog.total && prog.total > 0 && pct !== null) {
      return `${formatBytes(prog.received)} / ${formatBytes(prog.total)} (${pct}%)`;
    }
    return formatBytes(prog.received);
  };

  const routeLabel = () =>
    UPDATE_ROUTE_OPTIONS.find((opt) => opt.id === updateRouteMode())?.label() ??
    t("settings.about.updateRouteAuto");

  const proxyLabel = () => {
    const preset = updateProxyPreset();
    if (preset === "custom") {
      const custom = updateCustomProxyUrl();
      return custom ? custom.replace(/^https?:\/\//i, "").replace(/\/+$/, "") : t("settings.about.updateProxyCustom");
    }
    return preset;
  };

  const customProxyInvalid = () => {
    const val = updateCustomProxyUrl();
    return val.length > 0 && normalizeUpdateProxyBase(val) === null;
  };

  const toggleNotifyOnUpdate = (enabled: boolean) => {
    setNotifyOnUpdate(enabled);
    if (enabled) {
      void Notifications.permission()
        .then((perm) => {
          if (perm === "default") {
            return Notifications.requestPermission();
          }
          return perm;
        })
        .catch(() => {});
    }
  };

  return (
    <If when={props.showCard("about", ABOUT_KEYWORDS)}>
      <View testID="settings-about-section" class="gap-5">
        {/* Brand Hero Card */}
        <View
          testID="about-hero-card"
          class="gap-4 rounded-xl border border-border bg-background/50 p-5"
        >
          <View class="flex-row items-center gap-4">
            <View class="size-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border/70 bg-card p-1.5">
              <Image
                src={appIcon}
                accessibilityElementsHidden
                class="size-full object-contain"
              />
            </View>
            <View class="flex-1 min-w-0 gap-1">
              <View class="flex-row flex-wrap items-center gap-2">
                <Text class="text-lg font-semibold text-foreground">
                  {nshManifest.name}
                </Text>
                <Badge label={`v${nshManifest.version}`} />
              </View>
              <Text class="text-xs text-muted-foreground">
                {t("settings.about.tagline")}
              </Text>
            </View>
          </View>

          <View class="flex-row flex-wrap gap-2 border-t border-border pt-3">
            <Button
              label={
                copiedAboutInfo()
                  ? t("settings.about.copied")
                  : t("settings.about.copyInfo")
              }
              icon={copiedAboutInfo() ? "check" : "copy"}
              variant="outline"
              size="sm"
              testID="about-copy-info-btn"
              onPress={copyAboutInfo}
            />
            <Button
              label={t("settings.about.welcomeGuide")}
              icon="star"
              variant="outline"
              size="sm"
              testID="about-onboarding-btn"
              onPress={() => openOnboardingModal()}
            />
            <Button
              label={t("settings.about.openLogs")}
              icon="folder-open"
              variant="outline"
              size="sm"
              testID="about-open-logs-btn"
              onPress={() => {
                const dir = getLogDirPath();
                if (dir) openNewTab(dir);
              }}
            />
            <Button
              label={t("settings.about.openGithub")}
              icon="external-link"
              variant="ghost"
              size="sm"
              testID="about-github-btn"
              onPress={() => OsShell.openExternal(GITHUB_REPO_URL)}
            />
          </View>
        </View>

        {/* Argus-Style Grouped Updates Section */}
        <View class="gap-2.5">
          <Text class="text-sm font-semibold text-foreground">
            {t("settings.about.updateTitle")}
          </Text>

          <View
            testID="about-updates-group"
            class="overflow-hidden rounded-xl border border-border bg-background/50"
          >
            {/* Row 1: Update Status + Check / Download / Install Controls */}
            <View class="gap-2.5 border-b border-border/60 px-4 py-3.5">
              <View class="flex-row items-center justify-between gap-4">
                <View class="flex-1 min-w-0 flex-row items-start gap-3">
                  <View class="mt-0.5 w-5 shrink-0 items-center justify-center">
                    <Icon
                      name={statusIcon()}
                      size={15}
                      tone={
                        updateStatus() === "error"
                          ? "destructive"
                          : updateStatus() === "available" || updateStatus() === "ready"
                            ? "primary"
                            : "muted"
                      }
                    />
                  </View>
                  <View class="flex-1 min-w-0 gap-0.5">
                    <Text class="text-[13px] font-medium text-foreground">
                      {statusHeadline()}
                    </Text>
                    <Text class="text-xs text-muted-foreground">
                      {t("settings.about.updateCurrentVersion", { version: nshManifest.version })}
                    </Text>
                    <If when={lastUpdateCheckAt() !== null}>
                      <Text
                        testID="about-last-checked-text"
                        class="text-xs text-muted-foreground tabular-nums"
                      >
                        {t("settings.about.updateLastChecked", {
                          time: formatLastCheckedTime(lastUpdateCheckAt()!),
                          source: lastUpdateCheckSource(),
                        })}
                      </Text>
                    </If>
                  </View>
                </View>

                <View class="shrink-0">
                  <Button
                    label={checkButtonLabel()}
                    icon="refresh-cw"
                    variant="outline"
                    size="sm"
                    disabled={isBusyCheckingOrDownloading()}
                    testID="about-check-updates-btn"
                    onPress={() => void checkUpdatesManually()}
                  />
                </View>
              </View>

              <If when={updateStatus() !== "idle"}>
                <View testID="about-update-status" class="gap-2 pl-8">
                  <If when={updateStatus() === "up-to-date"}>
                    <Text class="text-xs text-muted-foreground">
                      {t("settings.about.updateUpToDate", { version: nshManifest.version })}
                    </Text>
                  </If>

                  <If when={updateStatus() === "dev"}>
                    <Text class="text-xs text-muted-foreground">
                      {t("settings.about.updateDevNotice")}
                    </Text>
                  </If>

                  <If when={updateStatus() === "error"}>
                    <Text class="text-xs text-destructive">
                      {t("settings.about.updateError", {
                        error: updateError() ?? t("common.unknownError"),
                      })}
                    </Text>
                  </If>

                  <If when={updateStatus() === "available" ? availableUpdate() : null}>
                    {(upd) => (
                      <View class="flex-row flex-wrap items-center gap-2 pt-0.5">
                        <If
                          when={upd().canInstall}
                          else={
                            <Button
                              label={t("settings.about.updateOpenDownload")}
                              icon="external-link"
                              variant="primary"
                              size="sm"
                              testID="about-open-download-btn"
                              onPress={openUpdateDownloadPage}
                            />
                          }
                        >
                          <Button
                            label={t("settings.about.updateDownloadBtn")}
                            icon="download"
                            variant="primary"
                            size="sm"
                            testID="about-download-update-btn"
                            onPress={() => void downloadAvailableUpdate({ autoQueueOnQuit: true })}
                          />
                        </If>
                        <If when={Boolean(upd().notes && upd().notes!.trim().length > 0)}>
                          <Button
                            label={t("settings.about.viewReleaseNotes")}
                            icon="book-open"
                            variant="outline"
                            size="sm"
                            testID="about-view-release-notes-btn"
                            onPress={openAvailableReleaseNotes}
                          />
                        </If>
                      </View>
                    )}
                  </If>

                  <If when={updateStatus() === "downloading"}>
                    <View class="gap-2 pt-0.5">
                      <View class="flex-row items-center justify-between gap-2">
                        <Text class="font-mono text-xs text-muted-foreground tabular-nums">
                          {downloadProgressText()}
                        </Text>
                        <Button
                          label={
                            updateCancelling()
                              ? t("settings.about.updateCancelling")
                              : t("common.cancel")
                          }
                          variant="outline"
                          size="xs"
                          disabled={updateCancelling()}
                          testID="about-cancel-download-btn"
                          onPress={cancelUpdateDownload}
                        />
                      </View>
                      <View class="h-1.5 overflow-hidden rounded-full bg-muted">
                        <View
                          class="h-full rounded-full bg-primary"
                          style={{
                            width: `${updateProgressPercent() ?? 20}%`,
                          }}
                        />
                      </View>
                    </View>
                  </If>

                  <If when={updateStatus() === "ready"}>
                    <View class="flex-row flex-wrap items-center gap-2 pt-0.5">
                      <Button
                        label={t("settings.about.updateInstallNow")}
                        icon="refresh-cw"
                        variant="primary"
                        size="sm"
                        testID="about-install-now-btn"
                        onPress={() => void applyUpdateNow()}
                      />
                      <If when={!installQueuedOnQuit()}>
                        <Button
                          label={t("settings.about.updateInstallOnQuit")}
                          variant="outline"
                          size="sm"
                          testID="about-install-quit-btn"
                          onPress={() => void applyUpdateOnQuit()}
                        />
                      </If>
                      <Button
                        label={t("settings.about.viewReleaseNotes")}
                        icon="book-open"
                        variant="ghost"
                        size="sm"
                        testID="about-ready-release-notes-btn"
                        onPress={openAvailableReleaseNotes}
                      />
                    </View>
                  </If>
                </View>
              </If>
            </View>

            {/* Row 2: Automatic Update Checks */}
            <SettingGroupRow
              icon="timer"
              title={t("settings.about.updateAutoCheckTitle")}
              description={t("settings.about.updateAutoCheckDesc")}
              right={
                <Switch
                  testID="about-auto-check-switch"
                  checked={autoCheckUpdates()}
                  onChange={(e) => {
                    setAutoCheckUpdates(e.checked);
                    syncAutoCheckUpdatesSchedule(e.checked);
                  }}
                  accessibilityLabel={t("settings.about.updateAutoCheckTitle")}
                  trackClass={SWITCH_TRACK_CLASS}
                  thumbClass={SWITCH_THUMB_CLASS}
                />
              }
            />

            {/* Row 3: Automatic Background Download */}
            <SettingGroupRow
              icon="cloud-download"
              title={t("settings.about.updateAutoDownloadTitle")}
              description={t("settings.about.updateAutoDownloadDesc")}
              right={
                <Switch
                  testID="about-auto-download-switch"
                  checked={autoDownloadUpdates()}
                  onChange={(e) => {
                    setAutoDownloadUpdates(e.checked);
                    if (
                      e.checked &&
                      updateStatus() === "available" &&
                      availableUpdate()?.canInstall
                    ) {
                      void downloadAvailableUpdate({ autoQueueOnQuit: true });
                    }
                  }}
                  accessibilityLabel={t("settings.about.updateAutoDownloadTitle")}
                  trackClass={SWITCH_TRACK_CLASS}
                  thumbClass={SWITCH_THUMB_CLASS}
                />
              }
            />

            {/* Row 4: Notify When Updates Are Available */}
            <SettingGroupRow
              icon="bell"
              title={t("settings.about.updateNotifyTitle")}
              description={t("settings.about.updateNotifyDesc")}
              right={
                <Switch
                  testID="about-notify-update-switch"
                  checked={notifyOnUpdate()}
                  onChange={(e) => toggleNotifyOnUpdate(e.checked)}
                  accessibilityLabel={t("settings.about.updateNotifyTitle")}
                  trackClass={SWITCH_TRACK_CLASS}
                  thumbClass={SWITCH_THUMB_CLASS}
                />
              }
            />

            {/* Row 5: Show Release Notes After Updating + View Current Release Button */}
            <SettingGroupRow
              icon="scroll-text"
              title={t("settings.about.updateShowNotesTitle")}
              description={t("settings.about.updateShowNotesDesc")}
              right={
                <View class="flex-row items-center gap-3">
                  <Button
                    label={t("settings.about.updateViewCurrentNotes")}
                    variant="outline"
                    size="sm"
                    testID="about-changelog-btn"
                    onPress={openCurrentReleaseNotes}
                  />
                  <Switch
                    testID="about-show-release-notes-switch"
                    checked={showReleaseNotesAfterUpdate()}
                    onChange={(e) => setShowReleaseNotesAfterUpdate(e.checked)}
                    accessibilityLabel={t("settings.about.updateShowNotesTitle")}
                    trackClass={SWITCH_TRACK_CLASS}
                    thumbClass={SWITCH_THUMB_CLASS}
                  />
                </View>
              }
            />

            {/* Row 6: Download Route */}
            <SettingGroupRow
              icon="globe"
              title={t("settings.about.updateRouteTitle")}
              description={t("settings.about.updateRouteDesc")}
              last={updateRouteMode() === "github"}
              right={
                <Menu
                  align="end"
                  trigger={
                    <BaseButton
                      testID="about-update-route-trigger"
                      accessibilityLabel={t("settings.about.updateRouteA11y")}
                      class={`h-8 flex-row items-center gap-2 rounded-(--radius) border border-border bg-card px-3 hover:bg-muted active:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                    >
                      <Text class="text-xs text-foreground">{routeLabel()}</Text>
                      <Icon name="chevron-down" size={12} tone="muted" />
                    </BaseButton>
                  }
                >
                  <Each of={UPDATE_ROUTE_OPTIONS} key={(opt) => opt.id}>
                    {(opt) => (
                      <MenuItem
                        label={opt().label()}
                        icon={updateRouteMode() === opt().id ? "check" : undefined}
                        onSelect={() => setUpdateRouteMode(opt().id)}
                      />
                    )}
                  </Each>
                </Menu>
              }
            />

            {/* Row 7: Acceleration Proxy (shown when route is Auto or Proxy only) */}
            <If when={updateRouteMode() !== "github"}>
              <View class="gap-2.5 px-4 py-3.5">
                <View class="flex-row items-center justify-between gap-4">
                  <View class="flex-1 min-w-0 flex-row items-center gap-3">
                    <View class="w-5 shrink-0 items-center justify-center">
                      <Icon name="arrow-up-down" size={15} tone="muted" />
                    </View>
                    <View class="flex-1 min-w-0 gap-0.5">
                      <Text class="text-[13px] font-medium text-foreground">
                        {t("settings.about.updateProxyTitle")}
                      </Text>
                      <Text class="text-xs text-muted-foreground">
                        {updateRouteMode() === "proxy"
                          ? t("settings.about.updateProxyDescOnly")
                          : t("settings.about.updateProxyDesc")}
                      </Text>
                    </View>
                  </View>
                  <View class="shrink-0">
                    <Menu
                      align="end"
                      trigger={
                        <BaseButton
                          testID="about-update-proxy-trigger"
                          accessibilityLabel={t("settings.about.updateProxyA11y")}
                          class={`h-8 flex-row items-center gap-2 rounded-(--radius) border border-border bg-card px-3 hover:bg-muted active:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                        >
                          <Text class="text-xs text-foreground">{proxyLabel()}</Text>
                          <Icon name="chevron-down" size={12} tone="muted" />
                        </BaseButton>
                      }
                    >
                      <Each of={UPDATE_PROXY_OPTIONS} key={(opt) => opt.id}>
                        {(opt) => (
                          <MenuItem
                            label={opt().label()}
                            icon={updateProxyPreset() === opt().id ? "check" : undefined}
                            onSelect={() => setUpdateProxyPreset(opt().id)}
                          />
                        )}
                      </Each>
                    </Menu>
                  </View>
                </View>

                <If when={updateProxyPreset() === "custom"}>
                  <View class="gap-1 pl-8">
                    <Input
                      testID="about-custom-proxy-input"
                      value={updateCustomProxyUrl()}
                      placeholder={t("settings.about.updateProxyCustomPlaceholder")}
                      accessibilityLabel={t("settings.about.updateProxyCustomA11y")}
                      onChange={(val) => setUpdateCustomProxyUrl(val)}
                      class="h-8 text-xs"
                    />
                    <If when={customProxyInvalid()}>
                      <Text class="text-xs text-destructive">
                        {t("settings.about.updateProxyCustomInvalid")}
                      </Text>
                    </If>
                  </View>
                </If>
              </View>
            </If>
          </View>
        </View>

        {/* Optional Index Service Update Notice */}
        <If when={indexStatus().serviceInstalled && indexStatus().serviceUpdateAvailable}>
          <View
            testID="about-service-update-notice"
            class="flex-row flex-wrap items-center justify-between gap-2.5 rounded-xl border border-primary/30 bg-accent/60 px-4 py-3"
          >
            <View class="flex-1 min-w-[180px] flex-row items-center gap-2">
              <Icon name="shield" size={14} tone="primary" />
              <Text class="flex-1 text-xs text-foreground">
                {t("launcher.updateServiceHint")}
              </Text>
            </View>
            <Button
              label={
                serviceUpdating()
                  ? t("launcher.updatingServiceBtn")
                  : t("launcher.updateService")
              }
              icon="download"
              variant="primary"
              size="sm"
              disabled={serviceUpdating()}
              testID="about-update-service-btn"
              onPress={installIndexService}
            />
          </View>
        </If>
      </View>
    </If>
  );
}
