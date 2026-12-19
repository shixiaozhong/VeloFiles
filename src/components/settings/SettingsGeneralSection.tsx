// General & Startup settings section (tray, tab restore, Windows shell integration, window mode, default location, terminal).
import { Image, platform, signal, View } from "nsh";
import { Button as BaseButton, Switch } from "nsh/base";
import { isAvailable as desktopAvailable } from "nsh/desktop";
import { OsShell } from "os-shell";
import { t } from "../../i18n";
import {
  autostartOpenWindow,
  defaultOpenLocation,
  detectedTerminals,
  detectedTerminalsLoaded,
  flushTabSession,
  launchAtLogin,
  launchAtLoginBusy,
  loadDetectedTerminals,
  minimizeToTray,
  refreshLaunchAtLogin,
  restoreTabsOnStartup,
  setAutostartOpenWindow,
  setDefaultOpenLocation,
  setLaunchAtLogin,
  setMinimizeToTray,
  setRestoreTabsOnStartup,
  setSingleWindowMode,
  setTerminalApp,
  setTerminalCustomPath,
  singleWindowMode,
  terminalApp,
  terminalCustomPath,
  type DefaultOpenLocation,
} from "../../store";
import {
  Button,
  Icon,
  Input,
  Menu,
  MenuItem,
  MenuSeparator,
  MOTION_CLASSES,
  Text,
  TooltipBubble,
  type IconName,
} from "../../ui";
import {
  SettingGroupRow,
  STARTUP_GROUP_KEYWORDS,
  TERMINAL_GROUP_KEYWORDS,
  type ShowCardFn,
} from "./settingsShared";

const DEFAULT_OPEN_LOCATION_OPTIONS: {
  id: DefaultOpenLocation;
  label: () => string;
  icon: IconName;
}[] = [
  { id: "home", label: () => t("settings.launcher.openLocHome"), icon: "home" },
  { id: "desktop", label: () => t("settings.launcher.openLocDesktop"), icon: "monitor" },
  { id: "downloads", label: () => t("settings.launcher.openLocDownloads"), icon: "download" },
  { id: "documents", label: () => t("settings.launcher.openLocDocuments"), icon: "file-text" },
  { id: "user", label: () => t("settings.launcher.openLocUser"), icon: "folder" },
];

export function SettingsGeneralSection(props: { showCard: ShowCardFn }) {
  const launchAtLoginNote = signal<string | null>(null);
  const initialShellStatus = OsShell.shellIntegrationStatus();
  const defaultFolderHandler = signal(initialShellStatus.defaultFolderHandler);
  const defaultFolderNote = signal<string | null>(null);
  const winEHandler = signal(initialShellStatus.winEHandler);
  const winENote = signal<string | null>(null);
  const terminalBrowseError = signal<string | null>(null);
  const terminalBrowsing = signal(false);
  const terminalCustomEditing = signal(false);

  if (desktopAvailable) {
    void refreshLaunchAtLogin();
  }
  void loadDetectedTerminals();

  const toggleDefaultFolderHandler = (next: boolean) => {
    defaultFolderNote.set(null);
    try {
      const applied = OsShell.setDefaultFolderHandler(next);
      defaultFolderHandler.set(applied);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      defaultFolderNote.set(
        msg.includes("UNAVAILABLE") || msg.includes("unavailable")
          ? t("settings.launcher.shellIntegrationUnavailable")
          : msg,
      );
    }
  };

  const toggleWinEHandler = (next: boolean) => {
    winENote.set(null);
    try {
      const applied = OsShell.setWinEHandler(next);
      winEHandler.set(applied);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      winENote.set(
        msg.includes("UNAVAILABLE") || msg.includes("unavailable")
          ? t("settings.launcher.shellIntegrationUnavailable")
          : msg,
      );
    }
  };

  const defaultOpenLocationLabel = () => {
    const cur = defaultOpenLocation();
    return (
      DEFAULT_OPEN_LOCATION_OPTIONS.find((opt) => opt.id === cur)?.label() ??
      t("settings.launcher.openLocHome")
    );
  };

  const toggleLaunchAtLogin = async (next: boolean) => {
    if (launchAtLoginBusy()) return;
    launchAtLoginNote.set(null);
    try {
      await setLaunchAtLogin(next);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      launchAtLoginNote.set(
        msg.includes("UNAVAILABLE") || msg.includes("unavailable")
          ? t("settings.launcher.loginUnavailable")
          : msg,
      );
    }
  };

  const selectedDetectedTerminal = () => {
    const id = terminalApp();
    if (id === "system" || id === "custom") return null;
    return detectedTerminals().find((item) => item.id === id) ?? null;
  };

  const customTerminalIconUri = (): string | null => {
    const custom = terminalCustomPath().trim();
    if (!custom) return null;
    const norm = custom.toLowerCase();
    const matched = detectedTerminals().find((item) => item.path.toLowerCase() === norm);
    if (matched?.iconUri) return matched.iconUri;
    if (!/\.(exe|lnk|ico)$/i.test(custom)) return null;
    try {
      return OsShell.systemIcon(custom, false, "exe") ?? null;
    } catch {
      return null;
    }
  };

  const selectedTerminalIconUri = (): string | null => {
    const id = terminalApp();
    if (id === "system") return null;
    if (id === "custom") return customTerminalIconUri();
    return selectedDetectedTerminal()?.iconUri ?? null;
  };

  const selectedTerminalFallbackIcon = (): IconName =>
    terminalApp() === "custom" ? "folder-open" : "terminal";

  const hasCustomTerminalPath = () => terminalCustomPath().trim().length > 0;

  const customTerminalMenuLabel = () => {
    const custom = terminalCustomPath().trim();
    if (custom) {
      const base = custom.split(/[\\/]/).pop();
      if (base) return t("settings.terminal.customWithExe", { name: base });
    }
    return t("settings.terminal.customOption");
  };

  const selectedTerminalLabel = () => {
    const id = terminalApp();
    if (id === "system") return t("settings.terminal.systemDefault");
    if (id === "custom") return customTerminalMenuLabel();
    const found = detectedTerminals().find((item) => item.id === id);
    return found ? found.name : id;
  };

  const selectedTerminalTooltip = (): string | null => {
    const id = terminalApp();
    if (id === "system") return t("settings.terminal.systemDefaultHint");
    if (id === "custom") {
      const custom = terminalCustomPath().trim();
      return custom || t("settings.terminal.customHint");
    }
    return selectedDetectedTerminal()?.path ?? null;
  };

  const showTerminalCustomEditor = () =>
    terminalApp() === "custom" && (terminalCustomEditing() || !hasCustomTerminalPath());

  const handleBrowseTerminalExe = async () => {
    if (terminalBrowsing()) return;
    terminalBrowseError.set(null);
    terminalBrowsing.set(true);
    try {
      const picked = await OsShell.pickFile(
        terminalCustomPath().trim(),
        t("settings.terminal.browseTitle"),
        t("settings.terminal.exeFilterName"),
        platform.os === "windows" ? "*.exe" : "*.*",
      );
      if (picked && picked.trim().length > 0) {
        setTerminalCustomPath(picked.trim());
        terminalCustomEditing.set(false);
      }
    } catch (err) {
      terminalBrowseError.set(err instanceof Error ? err.message : String(err));
    } finally {
      terminalBrowsing.set(false);
    }
  };

  return (
    <>
      <If when={props.showCard("general", STARTUP_GROUP_KEYWORDS)}>
      <View class="gap-2.5">
        <Text class="text-sm font-semibold text-foreground">
          {t("settings.launcher.startupSectionTitle")}
        </Text>
        <View
          testID="startup-settings-group"
          class="overflow-hidden rounded-xl border border-border bg-background/50"
        >
          <SettingGroupRow
            icon="app-window"
            title={t("settings.launcher.trayTitle")}
            description={t("settings.launcher.trayDesc")}
            right={
              <Switch
                checked={minimizeToTray()}
                onChange={(e) => setMinimizeToTray(e.checked)}
                accessibilityLabel={t("settings.launcher.trayA11y")}
                trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
              />
            }
          />

          <SettingGroupRow
            icon="rotate-ccw"
            title={t("settings.restoreTabs.title")}
            description={t("settings.restoreTabs.desc")}
            right={
              <Switch
                checked={restoreTabsOnStartup()}
                onChange={({ checked }) => {
                  setRestoreTabsOnStartup(checked);
                  flushTabSession();
                }}
                accessibilityLabel={t("settings.restoreTabs.title")}
                trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
              />
            }
          />

          <If when={platform.os === "windows"}>
            <SettingGroupRow
              icon="folder-open"
              title={t("settings.launcher.defaultFolderTitle")}
              description={t("settings.launcher.defaultFolderDesc")}
              note={defaultFolderNote()}
              right={
                <Switch
                  checked={defaultFolderHandler()}
                  onChange={(e) => toggleDefaultFolderHandler(e.checked)}
                  accessibilityLabel={t("settings.launcher.defaultFolderA11y")}
                  trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                  thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                />
              }
            />

            <SettingGroupRow
              icon="monitor"
              title={t("settings.launcher.winETitle")}
              description={t("settings.launcher.winEDesc")}
              note={winENote()}
              right={
                <Switch
                  checked={winEHandler()}
                  onChange={(e) => toggleWinEHandler(e.checked)}
                  accessibilityLabel={t("settings.launcher.winEA11y")}
                  trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                  thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                />
              }
            />
          </If>

          <SettingGroupRow
            icon="columns-2"
            title={t("settings.launcher.singleWindowTitle")}
            description={t("settings.launcher.singleWindowDesc")}
            right={
              <Switch
                checked={singleWindowMode()}
                onChange={(e) => setSingleWindowMode(e.checked)}
                accessibilityLabel={t("settings.launcher.singleWindowA11y")}
                trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
              />
            }
          />

          <If when={desktopAvailable}>
            <SettingGroupRow
              icon="zap"
              title={t("settings.launcher.loginTitle")}
              description={t("settings.launcher.loginDesc")}
              note={launchAtLoginNote()}
              right={
                <If
                  when={launchAtLogin() !== null}
                  else={<View class="h-5 w-10 rounded-full bg-muted p-0.5 opacity-60" />}
                >
                  <Switch
                    testID="launch-at-login-switch"
                    checked={launchAtLogin() === true}
                    disabled={launchAtLoginBusy()}
                    onChange={(e) => void toggleLaunchAtLogin(e.checked)}
                    accessibilityLabel={t("settings.launcher.loginA11y")}
                    trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                    thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                  />
                </If>
              }
            />

            <If when={launchAtLogin() === true}>
              <SettingGroupRow
                icon="app-window"
                title={t("settings.launcher.autostartOpenWindowTitle")}
                description={t("settings.launcher.autostartOpenWindowDesc")}
                right={
                  <Switch
                    testID="autostart-open-window-switch"
                    checked={autostartOpenWindow()}
                    onChange={(e) => setAutostartOpenWindow(e.checked)}
                    accessibilityLabel={t("settings.launcher.autostartOpenWindowA11y")}
                    trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                    thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                  />
                }
              />
            </If>
          </If>

          <SettingGroupRow
            icon="home"
            title={t("settings.launcher.defaultOpenLocationTitle")}
            description={t("settings.launcher.defaultOpenLocationDesc")}
            last
            right={
              <Menu
                align="end"
                trigger={
                  <BaseButton
                    testID="default-open-location-trigger"
                    accessibilityLabel={t("settings.launcher.defaultOpenLocationA11y")}
                    class={`h-8 min-w-[132px] flex-row items-center justify-between gap-2 rounded-(--radius) border border-border bg-card px-3 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                  >
                    <Text class="truncate text-xs font-medium text-foreground">
                      {defaultOpenLocationLabel()}
                    </Text>
                    <Icon name="chevron-down" size={13} tone="muted" />
                  </BaseButton>
                }
              >
                <Each of={DEFAULT_OPEN_LOCATION_OPTIONS} key={(opt) => opt.id}>
                  {(opt) => (
                    <MenuItem
                      label={opt().label()}
                      icon={defaultOpenLocation() === opt().id ? "check" : opt().icon}
                      onSelect={() => setDefaultOpenLocation(opt().id)}
                    />
                  )}
                </Each>
              </Menu>
            }
          />
        </View>
      </View>
    </If>

      <If when={props.showCard("general", TERMINAL_GROUP_KEYWORDS)}>
        <View class="gap-2.5">
          <Text class="text-sm font-semibold text-foreground">
            {t("settings.terminal.sectionTitle")}
          </Text>
          <View
            testID="terminal-settings-group"
            class="overflow-hidden rounded-xl border border-border bg-background/50"
          >
            <View class="gap-2.5 px-4 py-3.5">
              <View class="flex-row items-center justify-between gap-4">
                <View class="flex-1 min-w-0 flex-row items-center gap-3">
                  <View class="w-5 shrink-0 items-center justify-center">
                    <Icon name="terminal" size={15} tone="muted" />
                  </View>
                  <View class="flex-1 min-w-0 gap-0.5">
                    <Text class="text-[13px] font-medium text-foreground">
                      {t("settings.terminal.title")}
                    </Text>
                    <Text class="text-xs text-muted-foreground">
                      {t("settings.terminal.desc")}
                    </Text>
                  </View>
                </View>
                <View class="shrink-0">
                  <Menu
                    align="end"
                    onOpenChange={(open) => {
                      if (open) void loadDetectedTerminals(true);
                    }}
                    trigger={
                      <BaseButton
                        testID="terminal-app-trigger"
                        accessibilityLabel={t("settings.terminal.selectA11y")}
                        tooltip={
                          selectedTerminalTooltip() ? (
                            <TooltipBubble label={selectedTerminalTooltip()!} />
                          ) : undefined
                        }
                        class={`h-8 min-w-[164px] max-w-[260px] flex-row items-center justify-between gap-2 rounded-(--radius) border border-border bg-card px-3 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                      >
                        <View class="flex-1 min-w-0 flex-row items-center gap-2">
                          <If
                            when={selectedTerminalIconUri()}
                            else={
                              <Icon
                                name={selectedTerminalFallbackIcon()}
                                size={14}
                                tone="muted"
                                class="shrink-0"
                              />
                            }
                          >
                            {(uri) => (
                              <Image
                                src={uri()}
                                accessibilityElementsHidden
                                class="shrink-0 object-contain"
                                style={{ width: 14, height: 14 }}
                              />
                            )}
                          </If>
                          <Text class="truncate text-xs font-medium text-foreground">
                            {selectedTerminalLabel()}
                          </Text>
                        </View>
                        <Icon name="chevron-down" size={13} tone="muted" class="shrink-0" />
                      </BaseButton>
                    }
                  >
                    <MenuItem
                      label={t("settings.terminal.systemDefault")}
                      icon="terminal"
                      checked={terminalApp() === "system"}
                      onSelect={() => {
                        terminalBrowseError.set(null);
                        terminalCustomEditing.set(false);
                        setTerminalApp("system");
                      }}
                    />
                    <If when={detectedTerminals().length > 0}>
                      <MenuSeparator />
                    </If>
                    <Each of={detectedTerminals()} key={(item) => item.id}>
                      {(item) => (
                        <MenuItem
                          label={item().name}
                          icon="terminal"
                          iconUri={item().iconUri ?? undefined}
                          checked={terminalApp() === item().id}
                          onSelect={() => {
                            terminalBrowseError.set(null);
                            terminalCustomEditing.set(false);
                            setTerminalApp(item().id);
                          }}
                        />
                      )}
                    </Each>
                    <MenuSeparator />
                    <If
                      when={hasCustomTerminalPath()}
                      else={
                        <MenuItem
                          label={t("settings.terminal.customOption")}
                          icon="folder-open"
                          checked={terminalApp() === "custom"}
                          onSelect={() => {
                            terminalBrowseError.set(null);
                            terminalCustomEditing.set(true);
                            setTerminalApp("custom");
                          }}
                        />
                      }
                    >
                      <MenuItem
                        label={customTerminalMenuLabel()}
                        icon="folder-open"
                        iconUri={customTerminalIconUri() ?? undefined}
                        checked={terminalApp() === "custom"}
                        onSelect={() => {
                          terminalBrowseError.set(null);
                          terminalCustomEditing.set(false);
                          setTerminalApp("custom");
                        }}
                      />
                      <MenuItem
                        label={t("settings.terminal.changeCustomOption")}
                        icon="folder-open"
                        onSelect={() => {
                          terminalBrowseError.set(null);
                          setTerminalApp("custom");
                          terminalCustomEditing.set(true);
                        }}
                      />
                    </If>
                  </Menu>
                </View>
              </View>

              <If
                when={
                  terminalApp() !== "system" &&
                  terminalApp() !== "custom" &&
                  detectedTerminalsLoaded() &&
                  !selectedDetectedTerminal()
                }
              >
                <Text class="pl-8 text-xs text-destructive">
                  {t("settings.terminal.notFoundHint", { id: terminalApp() })}
                </Text>
              </If>

              <If when={showTerminalCustomEditor()}>
                <View testID="terminal-custom-row" class="gap-1.5 pl-8">
                  <View class="flex-row items-center gap-2">
                    <Input
                      testID="terminal-custom-path-input"
                      value={terminalCustomPath()}
                      onChange={(val) => {
                        terminalBrowseError.set(null);
                        setTerminalCustomPath(val);
                      }}
                      onSubmit={() => {
                        if (hasCustomTerminalPath()) {
                          terminalCustomEditing.set(false);
                        }
                      }}
                      placeholder={t("settings.terminal.customPlaceholder")}
                      accessibilityLabel={t("settings.terminal.customPathA11y")}
                      class="h-8 flex-1 text-xs"
                    />
                    <Button
                      testID="terminal-custom-browse-btn"
                      label={t("settings.terminal.browse")}
                      icon="folder-open"
                      variant="outline"
                      size="sm"
                      disabled={terminalBrowsing()}
                      accessibilityLabel={t("settings.terminal.browseA11y")}
                      onPress={() => void handleBrowseTerminalExe()}
                    />
                    <If when={hasCustomTerminalPath()}>
                      <Button
                        testID="terminal-custom-done-btn"
                        label={t("settings.terminal.done")}
                        variant="ghost"
                        size="sm"
                        accessibilityLabel={t("settings.terminal.doneA11y")}
                        onPress={() => terminalCustomEditing.set(false)}
                      />
                    </If>
                  </View>
                  <If when={terminalBrowseError()}>
                    {(err) => <Text class="text-xs text-destructive">{err()}</Text>}
                  </If>
                  <If when={!terminalBrowseError() && !hasCustomTerminalPath()}>
                    <Text class="text-xs text-muted-foreground">
                      {t("settings.terminal.customHint")}
                    </Text>
                  </If>
                </View>
              </If>
            </View>
          </View>
        </View>
      </If>
    </>
  );
}
