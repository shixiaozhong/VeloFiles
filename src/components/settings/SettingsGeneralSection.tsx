import { Picker } from "shadcn-nsh/select";
// General & Startup settings section (tray, tab restore, Windows shell integration, window mode, default location, terminal).
import { Image, platform, signal, View } from "nsh";
import { panelStyle } from "../../ui/chrome";
import { Button as BaseButton } from "nsh/base";
import { isAvailable as desktopAvailable } from "nsh/desktop";
import { OsShell } from "os-shell";
import { t } from "../../i18n";
import { explorerIntegrationCopy, setWinEHandler, winEHandler, winENote } from "../../store/winE";
import { externalNavigationUnavailable } from "../../store/externalNavigation";
import {
  autostartOpenWindow,
  defaultOpenLocation,
  detectedTerminals,
  detectedTerminalsLoaded,
  externalNavigationEnabled,
  flushTabSession,
  launchAtLogin,
  launchAtLoginBusy,
  loadDetectedTerminals,
  minimizeToTray,
  pickFile,
  refreshLaunchAtLogin,
  restoreTabsOnStartup,
  setAutostartOpenWindow,
  setDefaultOpenLocation,
  setExternalNavigationEnabled,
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
  Switch,
  Button,
  Icon,
  Input,
  Menu,
  MenuItem,
  MenuSeparator,
  Text,
  TooltipBubble,
  type IconName,
} from "../../ui";
import {
  createSettingDraft,
  SettingGroupRow,
  SettingSelect,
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
  const integration = explorerIntegrationCopy(initialShellStatus.directLaunchActive);
  const defaultFolderHandler = signal(initialShellStatus.defaultFolderHandler);
  const defaultFolderNote = signal<string | null>(null);
  const terminalMenuOpen = signal(false);
  const terminalBrowseError = signal<string | null>(null);
  const terminalBrowsing = signal(false);
  const terminalCustomEditing = signal(false);
  const customPath = createSettingDraft(terminalCustomPath, setTerminalCustomPath);
  const finishPath = () => {
    customPath.commit();
    if (customPath.value()) terminalCustomEditing.set(false);
  };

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

  const hasCustomTerminalPath = () => customPath.value().trim().length > 0;

  const customTerminalMenuLabel = () => {
    const custom = customPath.value().trim();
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
      const picked = await pickFile(
        customPath.value().trim(),
        t("settings.terminal.browseTitle"),
        platform.os === "windows"
          ? { allowAll: true, label: t("settings.terminal.exeFilterName"), extensions: new Set(["exe"]) }
          : undefined,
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
        <Text variant="section" class="text-foreground">
          {t("settings.launcher.startupSectionTitle")}
        </Text>
        <View
          testID="startup-settings-group"
          style={panelStyle("card")}
          class="overflow-hidden border"
        >
          <SettingGroupRow
            icon="app-window"
            title={t("settings.launcher.trayTitle")}
            description={t("settings.launcher.trayDesc")}
            right={
              <Switch
                checked={minimizeToTray()}
                onCheckedChange={(checked) => setMinimizeToTray(checked)}
                accessibilityLabel={t("settings.launcher.trayA11y")}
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
                onCheckedChange={(checked) => {
                  setRestoreTabsOnStartup(checked);
                  flushTabSession();
                }}
                accessibilityLabel={t("settings.restoreTabs.title")}
              />
            }
          />

          <If when={platform.os === "windows"}>
            <SettingGroupRow
              icon="folder-open"
              title={t("settings.launcher.defaultFolderTitle")}
              description={t("settings.launcher.defaultFolderDesc")}
              note={defaultFolderNote()}
              info={integration.taskbarNote(defaultFolderHandler())}
              right={
                <Switch
                  checked={defaultFolderHandler()}
                  onCheckedChange={(checked) => toggleDefaultFolderHandler(checked)}
                  accessibilityLabel={t("settings.launcher.defaultFolderA11y")}
                />
              }
            />

            <SettingGroupRow
              icon="monitor"
              title={integration.title()}
              description={integration.description()}
              note={winENote()}
              right={
                <Switch
                  checked={winEHandler()}
                  onCheckedChange={(checked) => setWinEHandler(checked)}
                  accessibilityLabel={integration.label()}
                />
              }
            />

            <SettingGroupRow
              icon="folder-open"
              title={t("settings.launcher.externalNavigationTitle")}
              description={t("settings.launcher.externalNavigationDesc")}
              note={
                externalNavigationUnavailable() ? t("settings.launcher.externalNavigationUnavailable") : null
              }
              right={
                <Switch
                  testID="external-navigation-switch"
                  checked={externalNavigationEnabled()}
                  onCheckedChange={setExternalNavigationEnabled}
                  accessibilityLabel={t("settings.launcher.externalNavigationTitle")}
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
                onCheckedChange={(checked) => setSingleWindowMode(checked)}
                accessibilityLabel={t("settings.launcher.singleWindowA11y")}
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
                    onCheckedChange={(checked) => void toggleLaunchAtLogin(checked)}
                    accessibilityLabel={t("settings.launcher.loginA11y")}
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
                    onCheckedChange={(checked) => setAutostartOpenWindow(checked)}
                    accessibilityLabel={t("settings.launcher.autostartOpenWindowA11y")}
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
              <SettingSelect
                testID="default-open-location-trigger"
                accessibilityLabel={t("settings.launcher.defaultOpenLocationA11y")}
                value={defaultOpenLocation()}
                options={DEFAULT_OPEN_LOCATION_OPTIONS}
                onChange={setDefaultOpenLocation}
              />
            }
          />
        </View>
      </View>
    </If>

      <If when={props.showCard("general", TERMINAL_GROUP_KEYWORDS)}>
        <View class="gap-2.5">
          <Text variant="section" class="text-foreground">
            {t("settings.terminal.sectionTitle")}
          </Text>
          <View
            testID="terminal-settings-group"
            style={panelStyle("card")}
            class="overflow-hidden border"
          >
            <View class="gap-2.5 px-4 py-3.5">
              <View class="flex-row items-center justify-between gap-4">
                <View class="flex-1 min-w-0 flex-row items-center gap-3">
                  <View class="w-5 shrink-0 items-center justify-center">
                    <Icon name="terminal" size={15} tone="muted" />
                  </View>
                  <View class="flex-1 min-w-0 gap-0.5">
                    <Text variant="setting" class="text-foreground">
                      {t("settings.terminal.title")}
                    </Text>
                    <Text variant="detail" class="text-muted-foreground">
                      {t("settings.terminal.desc")}
                    </Text>
                  </View>
                </View>
                <View class="shrink-0">
                  <Menu
                    align="end"
                    onOpenChange={(open) => {
                      terminalMenuOpen.set(open);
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
                        class="shrink-0"
                      >
                        <Picker
                          title={selectedTerminalLabel()}
                          open={terminalMenuOpen()}
                          style={{ minWidth: 160, maxWidth: 260, height: 32, minHeight: 32 }}
                          leading={
                            <If
                              when={selectedTerminalIconUri()}
                              else={<Icon name={selectedTerminalFallbackIcon()} size={14} tone="muted" />}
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
                          }
                        />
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
                <Text variant="detail" class="pl-8 text-destructive">
                  {t("settings.terminal.notFoundHint", { id: terminalApp() })}
                </Text>
              </If>

              <If when={showTerminalCustomEditor()}>
                <View testID="terminal-custom-row" class="gap-1.5 pl-8">
                  <View class="flex-row items-center gap-2">
                    <Input
                      testID="terminal-custom-path-input"
                      value={customPath.value()}
                      onChange={(val) => {
                        terminalBrowseError.set(null);
                        terminalCustomEditing.set(true);
                        customPath.value.set(val);
                      }}
                      onBlur={customPath.commit}
                      onSubmit={finishPath}
                      placeholder={t("settings.terminal.customPlaceholder")}
                      accessibilityLabel={t("settings.terminal.customPathA11y")}
                      class="h-8 flex-1"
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
                        onPress={finishPath}
                      />
                    </If>
                  </View>
                  <If when={terminalBrowseError()}>
                    {(err) => <Text variant="detail" class="text-destructive">{err()}</Text>}
                  </If>
                  <If when={!terminalBrowseError() && !hasCustomTerminalPath()}>
                    <Text variant="detail" class="text-muted-foreground">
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
