// Settings -> Plugin Marketplace section: categorized on-demand Marketplace with live search,
// plugin detail inspection dialog, Installed plugins manager with auto-generated settings,
// and a compact local/developer import menu.
import { cleanup, computed, effect, keymap, linkedSignal, signal, View } from "nsh";
import { Button as BaseButton, Switch, Tab, Tabs } from "nsh/base";
import { OsShell } from "os-shell";
import { t } from "../../i18n";
import {
  currentWindowId,
  PluginReviewCancelled,
  catalogRefreshing,
  dismissToast,
  getCatalogPackageForCurrentPlatform,
  getInstalledPlugin,
  getPluginSettingValue,
  hasLocalOfficialPluginPackage,
  inferPluginCategory,
  installedPlugins,
  installOfficialPlugin,
  installPluginFromArchive,
  installPluginFromFolder,
  isInstallingPlugin,
  isOfficialPreviewPackId,
  localizedPluginText,
  needsPluginMigration,
  OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID,
  OFFICIAL_GIT_PLUGIN_ID,
  OFFICIAL_SMART_COLLECTIONS_PLUGIN_ID,
  tidyEnabled,
  tidyRuleDialog,
  pendingDeleteTidyRule,
  tidyDryRunDialog,
  smartRulesTransferDialog,
  pendingDeleteSmartCollection,
  smartCollectionDialog,
  OFFICIAL_SMART_ORGANIZE_PLUGIN_ID,
  officialCatalog,
  openPluginsDirectory,
  pendingPluginMigrations,
  refreshInstalledPlugins,
  refreshOfficialPluginCatalog,
  setPluginEnabled,
  setPluginSettingValue,
  showNotice,
  toasts,
  uninstallPluginById,
  type InstalledPlugin,
  type OfficialPluginCatalogItem,
  type PluginCategory,
  type PluginManifest,
  type PluginSettingSchema,
} from "../../store";
import {
  Badge,
  Button,
  Dialog,
  Icon,
  IconButton,
  Input,
  Menu,
  MenuItem,
  MenuSeparator,
  MOTION_CLASSES,
  Text,
  type IconName,
} from "../../ui";
import { AmbientWallpaperPluginSettings } from "./AmbientWallpaperPluginSettings";
import { permissionLabel } from "./PluginAccessDialog";
import { PluginRuntime } from "./PluginRuntime";
import { PluginTrustBadge } from "./PluginTrustBadge";
import { SmartOrganizePluginSettings } from "./SmartOrganizePluginSettings";
import { SmartCollectionsPluginSettings } from "./SmartCollectionsPluginSettings";
import { GitPluginSettings } from "./GitPluginSettings";
import { Model3dPluginSettings } from "./Model3dPluginSettings";
import {
  getSettingsTabState,
  patchSettingsTabState,
  PLUGINS_KEYWORDS,
  requestedSettingsEntry,
  type MarketplaceCategoryFilter,
  type PluginsViewTab,
  type ShowCardFn,
} from "./settingsShared";

const SWITCH_TRACK_CLASS = "w-10 rounded-full bg-muted p-0.5 checked:bg-primary";
const SWITCH_THUMB_CLASS =
  "size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5";

interface CategoryMeta {
  id: MarketplaceCategoryFilter;
  icon: IconName;
  label: () => string;
}

const MARKETPLACE_CATEGORIES: CategoryMeta[] = [
  { id: "all", icon: "layout-grid", label: () => t("settings.plugins.catAll") },
  { id: "preview", icon: "eye", label: () => t("settings.plugins.catPreview") },
  { id: "files", icon: "folder", label: () => t("settings.plugins.catFiles") },
  { id: "media", icon: "image", label: () => t("settings.plugins.catMedia") },
  { id: "developer", icon: "file-code", label: () => t("settings.plugins.catDeveloper") },
  { id: "automation", icon: "zap", label: () => t("settings.plugins.catAutomation") },
];

const KNOWN_PLUGIN_ICONS = new Set<string>([
  "sparkles",
  "box",
  "package",
  "puzzle",
  "list",
  "file-code",
  "file-text",
  "file-braces",
  "file-image",
  "file-archive",
  "terminal",
  "zap",
  "eye",
  "tag",
  "database",
  "folder",
  "git-branch",
  "shield",
  "image",
  "check",
]);

export function resolvePluginIconName(raw?: string): IconName {
  if (raw && KNOWN_PLUGIN_ICONS.has(raw)) {
    return raw as IconName;
  }
  return "puzzle";
}

function categoryLabel(cat: PluginCategory): string {
  switch (cat) {
    case "preview":
      return t("settings.plugins.catPreview");
    case "files":
      return t("settings.plugins.catFiles");
    case "media":
      return t("settings.plugins.catMedia");
    case "developer":
      return t("settings.plugins.catDeveloper");
    case "automation":
      return t("settings.plugins.catAutomation");
  }
}

function InstalledPluginHeading(props: { manifest: PluginManifest; detail?: boolean }) {
  const m = () => props.manifest;
  const metadata = () => [
    `v${m().version}`,
    categoryLabel(inferPluginCategory(m())),
    m().runtime === "sidecar" ? t("settings.plugins.runtimeSidecar") : t("settings.plugins.runtimeScript"),
    m().official ? undefined : m().verifiedPublisher,
  ].filter(Boolean).join(" · ");
  return (
    <View class="gap-1">
      <View class="flex-row flex-wrap items-center gap-1.5">
        <Text class={`font-semibold text-foreground ${props.detail ? "text-sm" : "text-[13px]"}`}>
          {localizedPluginText(m().name, m().nameZh)}
        </Text>
        <PluginTrustBadge testID={`plugin-trust-${m().id}`} manifest={m()} />
      </View>
      <Text class="text-[11px] text-muted-foreground tabular-nums">{metadata()}</Text>
      <If when={localizedPluginText(m().description, m().descriptionZh)}>
        {(desc) => <Text class="text-xs text-muted-foreground">{desc()}</Text>}
      </If>
    </View>
  );
}

function formatPackageSize(bytes?: number | null): string | null {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function matchesSearchQuery(item: OfficialPluginCatalogItem, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const hay = [
    item.id,
    item.name,
    item.nameZh ?? "",
    item.description,
    item.descriptionZh ?? "",
    item.author,
    item.category,
    categoryLabel(item.category),
    ...(item.tags ?? []),
    ...(item.extensions ?? []).map((e) => `.${e}`),
  ]
    .join(" ")
    .toLowerCase();
  return q.split(/\s+/).every((term) => hay.includes(term));
}

function PluginSettingControl(props: {
  plugin: InstalledPlugin;
  schema: PluginSettingSchema;
}) {
  const currentVal = () => getPluginSettingValue(props.plugin, props.schema.key);

  if (props.schema.type === "boolean") {
    return (
      <Switch
        testID={`plugin-setting-${props.plugin.id}-${props.schema.key}`}
        checked={Boolean(currentVal())}
        onChange={({ checked }) =>
          setPluginSettingValue(props.plugin.id, props.schema.key, checked)
        }
        accessibilityLabel={localizedPluginText(props.schema.title, props.schema.titleZh)}
        trackClass={SWITCH_TRACK_CLASS}
        thumbClass={SWITCH_THUMB_CLASS}
      />
    );
  }

  if (props.schema.type === "select" && Array.isArray(props.schema.options)) {
    const options = props.schema.options;
    const selectedLabel = () => {
      const val = String(currentVal() ?? "");
      const opt = options.find((o) => o.value === val) ?? options[0];
      return opt ? localizedPluginText(opt.label, opt.labelZh) : val;
    };
    return (
      <Menu
        align="end"
        trigger={
          <BaseButton
            testID={`plugin-setting-${props.plugin.id}-${props.schema.key}`}
            accessibilityLabel={localizedPluginText(props.schema.title, props.schema.titleZh)}
            class={`h-7 min-w-[128px] flex-row items-center justify-between gap-2 rounded-(--radius) border border-border bg-card px-2.5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
          >
            <Text class="truncate text-xs font-medium text-foreground">{selectedLabel()}</Text>
            <Icon name="chevron-down" size={12} tone="muted" />
          </BaseButton>
        }
      >
        <Each of={options} key={(o) => o.value}>
          {(opt) => (
            <MenuItem
              label={localizedPluginText(opt().label, opt().labelZh)}
              checked={String(currentVal() ?? "") === opt().value}
              onSelect={() =>
                setPluginSettingValue(props.plugin.id, props.schema.key, opt().value)
              }
            />
          )}
        </Each>
      </Menu>
    );
  }

  return (
    <Input
      testID={`plugin-setting-${props.plugin.id}-${props.schema.key}`}
      value={String(currentVal() ?? "")}
      onChange={(val) => {
        if (props.schema.type === "number") {
          const num = Number(val);
          if (Number.isFinite(num)) {
            setPluginSettingValue(props.plugin.id, props.schema.key, num);
          }
        } else {
          setPluginSettingValue(props.plugin.id, props.schema.key, val);
        }
      }}
      accessibilityLabel={localizedPluginText(props.schema.title, props.schema.titleZh)}
      class="h-7 w-44 text-xs"
    />
  );
}

function MarketplacePluginCard(props: {
  item: OfficialPluginCatalogItem;
  onInstall: (item: OfficialPluginCatalogItem) => void;
  onUninstall: (plugin: InstalledPlugin) => void;
  onManage: () => void;
  onInspect: (item: OfficialPluginCatalogItem) => void;
}) {
  const installedHover = signal(false);
  const installedFocused = signal(false);
  const installed = () => getInstalledPlugin(props.item.id);
  const busy = () => isInstallingPlugin(props.item.id);
  const isLocalPkg = () => hasLocalOfficialPluginPackage(props.item);
  const showUninstall = () => installedHover() || installedFocused();
  const hasUpdate = () => {
    const inst = installed();
    return needsPluginMigration(props.item.id) || Boolean(inst && inst.manifest.version !== props.item.version);
  };
  const pkgSize = () => formatPackageSize(getCatalogPackageForCurrentPlatform(props.item)?.size);
  const metaLine = () => {
    const parts = [categoryLabel(props.item.category), `v${props.item.version}`];
    const sz = pkgSize();
    if (sz) parts.push(sz);
    return parts.join(" · ");
  };

  return (
    <View
      testID={`official-plugin-${props.item.id}`}
      class="flex-1 min-w-0 justify-between gap-3 rounded-xl border border-border bg-background/50 p-4"
    >
      <View class="gap-2.5">
        {/* Card Header */}
        <View class="flex-row items-start gap-3">
          <View class="size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-card">
            <Icon name={resolvePluginIconName(props.item.icon)} size={18} tone="primary" />
          </View>
          <View class="flex-1 min-w-0 gap-0.5">
            <View class="flex-row items-center gap-1.5">
              <Text class="min-w-0 shrink truncate text-[13px] font-semibold text-foreground">
                {localizedPluginText(props.item.name, props.item.nameZh)}
              </Text>
              <If when={hasUpdate() ? null : installed()?.manifest}>
                {(manifest) => <PluginTrustBadge testID={`market-trust-${props.item.id}`} manifest={manifest()} />}
              </If>
            </View>
            <Text class="truncate text-[11px] text-muted-foreground tabular-nums">
              {metaLine()}
            </Text>
          </View>
        </View>

        {/* Description */}
        <Text class="text-xs leading-relaxed text-muted-foreground">
          {localizedPluginText(props.item.description, props.item.descriptionZh)}
        </Text>

        {/* Capabilities / Extensions Chips */}
        <View class="flex-row flex-wrap items-center gap-1.5">
          <Badge
            label={
              props.item.runtime === "sidecar"
                ? t("settings.plugins.runtimeSidecar")
                : t("settings.plugins.runtimeScript")
            }
            tone="muted"
          />
          <If when={(props.item.extensions ?? []).length > 0}>
            <Each of={(props.item.extensions ?? []).slice(0, 6)} key={(ext) => ext}>
              {(ext) => <Badge label={`.${ext().toLowerCase()}`} tone="muted" />}
            </Each>
          </If>
          <If when={(props.item.extensions ?? []).length === 0 && (props.item.actionsCount ?? 0) > 0}>
            <Badge
              label={t("settings.plugins.capabilityActions", {
                count: props.item.actionsCount ?? 0,
              })}
              tone="muted"
            />
          </If>
        </View>
      </View>

      {/* Card Footer */}
      <View class="flex-row items-center justify-between gap-2 border-t border-border/60 pt-2.5">
        <Button
          testID={`official-plugin-details-btn-${props.item.id}`}
          label={t("settings.plugins.detailsBtn")}
          icon="info"
          variant="ghost"
          size="xs"
          onPress={() => props.onInspect(props.item)}
        />

        <If
          when={!installed() || hasUpdate()}
          else={
            <View class="flex-row items-center gap-1.5">
              <BaseButton
                testID={`official-plugin-installed-badge-${props.item.id}`}
                accessibilityLabel={t("settings.plugins.uninstallA11y", {
                  name: localizedPluginText(props.item.name, props.item.nameZh),
                })}
                onMouseEnter={() => installedHover.set(true)}
                onMouseLeave={() => installedHover.set(false)}
                onFocusIn={() => installedFocused.set(true)}
                onFocusOut={() => installedFocused.set(false)}
                onPress={() => {
                  installedHover.set(false);
                  installedFocused.set(false);
                  const inst = installed();
                  if (inst) props.onUninstall(inst);
                }}
                class={`h-6 min-w-[56px] flex-row items-center justify-center gap-1 rounded-(--radius) px-2 focus-visible:outline-2 focus-visible:outline-ring ${
                  showUninstall() ? "bg-destructive/15" : "bg-success/15"
                } ${MOTION_CLASSES.buttonPress}`}
              >
                <If when={showUninstall()}>
                  <Icon name="trash-2" size={11} tone="destructive" />
                </If>
                <Text
                  class={`text-xs font-medium ${
                    showUninstall() ? "text-destructive" : "text-success"
                  }`}
                >
                  {showUninstall()
                    ? t("settings.plugins.uninstallBtn")
                    : t("settings.plugins.installedBadge")}
                </Text>
              </BaseButton>
              <IconButton
                testID={`official-plugin-manage-btn-${props.item.id}`}
                icon="settings"
                iconTone="muted"
                variant="outline"
                size="xs"
                accessibilityLabel={t("settings.plugins.settingsBtn")}
                tooltip={t("settings.plugins.settingsBtn")}
                onPress={props.onManage}
              />
            </View>
          }
        >
          <Button
            testID={`official-plugin-install-btn-${props.item.id}`}
            label={
              busy()
                ? t("settings.plugins.installing")
                : hasUpdate()
                  ? t(needsPluginMigration(props.item.id) ? "settings.plugins.migrationUpdate" : "settings.plugins.updateBtn")
                  : isLocalPkg()
                    ? t("settings.plugins.installBtn")
                    : t("settings.plugins.downloadBtn")
            }
            icon={isLocalPkg() && !hasUpdate() ? "package" : "download"}
            variant="primary"
            size="xs"
            disabled={busy()}
            onPress={() => props.onInstall(props.item)}
          />
        </If>
      </View>
    </View>
  );
}

export function SettingsPluginsSection(props: {
  showCard: ShowCardFn;
  tabKey: string;
  resetSubpageSeq: () => number;
}) {
  const initialPluginsState =
    requestedSettingsEntry()?.section === "plugins"
      ? undefined
      : getSettingsTabState(props.tabKey)?.plugins;

  let prevTabReqSeq = requestedSettingsEntry()?.seq ?? 0;
  let lastActiveTab: PluginsViewTab = initialPluginsState?.activeTab ?? "marketplace";
  const activeTab = linkedSignal<PluginsViewTab>(() => {
    const req = requestedSettingsEntry();
    const reqSeq = req?.seq ?? 0;
    if (req && req.section === "plugins" && reqSeq !== prevTabReqSeq) {
      prevTabReqSeq = reqSeq;
      lastActiveTab = "marketplace";
      return "marketplace";
    }
    prevTabReqSeq = reqSeq;
    return lastActiveTab;
  });

  const selectedCategory = signal<MarketplaceCategoryFilter>(
    initialPluginsState?.selectedCategory ?? "all",
  );
  const searchQuery = signal(initialPluginsState?.searchQuery ?? "");
  const importing = signal(false);
  const inspectedItem = signal<OfficialPluginCatalogItem | null>(null);

  let prevConfigReqSeq = requestedSettingsEntry()?.seq ?? 0;
  let prevResetSeq = props.resetSubpageSeq();
  let lastConfiguringId: string | null =
    requestedSettingsEntry()?.pluginId ?? initialPluginsState?.configuringPluginId ?? null;
  const configuringPluginId = linkedSignal<string | null>(() => {
    const req = requestedSettingsEntry();
    const resetSeq = props.resetSubpageSeq();
    const reqSeq = req?.seq ?? 0;
    if (req && req.section === "plugins" && reqSeq !== prevConfigReqSeq) {
      prevConfigReqSeq = reqSeq;
      lastConfiguringId = req.pluginId ?? null;
      return lastConfiguringId;
    }
    prevConfigReqSeq = reqSeq;
    if (resetSeq !== prevResetSeq) {
      prevResetSeq = resetSeq;
      lastConfiguringId = null;
      return null;
    }
    return lastConfiguringId;
  });

  effect(() => {
    const nextTab = activeTab();
    const nextCategory = selectedCategory();
    const nextSearch = searchQuery();
    const nextConfiguringId = configuringPluginId();
    lastActiveTab = nextTab;
    lastConfiguringId = nextConfiguringId;
    patchSettingsTabState(props.tabKey, {
      plugins: {
        activeTab: nextTab,
        selectedCategory: nextCategory,
        searchQuery: nextSearch,
        configuringPluginId: nextConfiguringId,
      },
    });
  });

  const configuringPlugin = computed<InstalledPlugin | null>(() => {
    const id = configuringPluginId();
    return id ? getInstalledPlugin(id) : null;
  });

  const hasPluginSettings = (plugin: InstalledPlugin): boolean =>
    isOfficialPreviewPackId(plugin.id) ||
    plugin.id === OFFICIAL_SMART_COLLECTIONS_PLUGIN_ID ||
    plugin.id === OFFICIAL_GIT_PLUGIN_ID ||
    plugin.id === OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID ||
    (plugin.manifest.contributes?.settings?.length ?? 0) > 0;

  effect(() => {
    if (!inspectedItem()) return;
    const unbind = keymap.bind("escape", () => inspectedItem.set(null), {
      when: "always",
      overFocused: true,
    });
    cleanup(unbind);
  });

  effect(() => {
    if (!configuringPluginId() || inspectedItem() || tidyRuleDialog() || pendingDeleteTidyRule() ||
        tidyDryRunDialog() || smartRulesTransferDialog() || smartCollectionDialog() || pendingDeleteSmartCollection()) return;
    const unbind = keymap.bind("escape", () => configuringPluginId.set(null), {
      when: "always",
      overFocused: true,
    });
    cleanup(unbind);
  });

  queueMicrotask(() => {
    void refreshInstalledPlugins();
  });

  const searchFilteredCatalog = computed(() =>
    officialCatalog().filter((item) => matchesSearchQuery(item, searchQuery())),
  );

  const filteredCatalog = computed(() => {
    const cat = selectedCategory();
    const list = searchFilteredCatalog();
    return cat === "all" ? list : list.filter((item) => item.category === cat);
  });

  const catalogRows = computed(() => {
    const list = filteredCatalog();
    const rows: { key: string; left: OfficialPluginCatalogItem; right: OfficialPluginCatalogItem | null }[] =
      [];
    for (let i = 0; i < list.length; i += 2) {
      const left = list[i];
      const right = list[i + 1] ?? null;
      rows.push({
        key: right ? `${left.id}__${right.id}` : left.id,
        left,
        right,
      });
    }
    return rows;
  });

  const categoryCount = (cat: MarketplaceCategoryFilter): number => {
    const list = searchFilteredCatalog();
    if (cat === "all") return list.length;
    return list.filter((item) => item.category === cat).length;
  };

  const enabledInstalledCount = computed(
    () => installedPlugins().filter((p) => p.enabled).length,
  );
  const migrations = pendingPluginMigrations;
  const installedCount = () => installedPlugins().length + migrations().length;
  // Once the persistent prompt is visible, the startup toast can cover a row.
  effect(() => {
    if (!props.showCard("plugins", PLUGINS_KEYWORDS) || !migrations().length) return;
    const message = t("settings.plugins.migrationNotice", { count: migrations().length });
    const notice = toasts().find((toast) => toast.message === message);
    if (notice) queueMicrotask(() => dismissToast(notice.id));
  });

  const handleImportArchive = async () => {
    if (importing()) return;
    importing.set(true);
    try {
      const reviewWindow = currentWindowId();
      const picked = await OsShell.pickFile(
        "",
        t("settings.plugins.pickArchiveTitle"),
        t("settings.plugins.archiveFilterName"),
        "*.vfplugin;*.zip",
      );
      if (!picked || !picked.trim()) return;
      const installed = await installPluginFromArchive(picked.trim(), reviewWindow);
      activeTab.set("installed");
      showNotice(
        t("settings.plugins.installSuccess", {
          name: localizedPluginText(installed.manifest.name, installed.manifest.nameZh),
        }),
      );
    } catch (err) {
      if (err instanceof PluginReviewCancelled) return;
      showNotice(err instanceof Error ? err.message : String(err), true);
    } finally {
      importing.set(false);
    }
  };

  const handleImportFolder = async () => {
    if (importing()) return;
    importing.set(true);
    try {
      const reviewWindow = currentWindowId();
      const picked = await OsShell.pickFolder("", t("settings.plugins.pickFolderTitle"));
      if (!picked || !picked.trim()) return;
      const installed = await installPluginFromFolder(picked.trim(), reviewWindow);
      activeTab.set("installed");
      showNotice(
        t("settings.plugins.installSuccess", {
          name: localizedPluginText(installed.manifest.name, installed.manifest.nameZh),
        }),
      );
    } catch (err) {
      if (err instanceof PluginReviewCancelled) return;
      showNotice(err instanceof Error ? err.message : String(err), true);
    } finally {
      importing.set(false);
    }
  };

  const handleInstallOfficial = async (item: OfficialPluginCatalogItem) => {
    const migrating = needsPluginMigration(item.id);
    try {
      const installed = await installOfficialPlugin(item);
      showNotice(
        t(migrating ? "settings.plugins.migrationSuccess" : "settings.plugins.installSuccess", {
          name: localizedPluginText(installed.manifest.name, installed.manifest.nameZh),
        }),
      );
    } catch (err) {
      if (err instanceof PluginReviewCancelled) return;
      const reason = err instanceof Error ? err.message : String(err);
      showNotice(migrating ? t("settings.plugins.migrationFailed", { reason }) : reason, true);
    }
  };

  const handleUninstall = async (plugin: InstalledPlugin) => {
    try {
      const displayName = localizedPluginText(plugin.manifest.name, plugin.manifest.nameZh);
      if (configuringPluginId() === plugin.id) {
        configuringPluginId.set(null);
      }
      await uninstallPluginById(plugin.id);
      showNotice(t("settings.plugins.uninstallSuccess", { name: displayName }));
    } catch (err) {
      showNotice(err instanceof Error ? err.message : String(err), true);
    }
  };

  const findCatalogUpdate = (plugin: InstalledPlugin): OfficialPluginCatalogItem | null => {
    const match = officialCatalog().find((c) => c.id === plugin.id);
    if (!match || match.version === plugin.manifest.version) return null;
    return match;
  };

  return (
    <If when={props.showCard("plugins", PLUGINS_KEYWORDS)}>
      <View testID="settings-plugins-section" class="gap-4">
        {/* Dedicated Full-Width Plugin Settings Sub-page (keeps Installed list compact & scannable) */}
        <If
          when={configuringPlugin()}
          else={
            <View class="gap-4">
              {/* Top Marketplace Toolbar: View Switcher (Marketplace / Installed) + Refresh + Local Install Menu */}
              <View class="flex-row flex-wrap items-center justify-between gap-3">
          <Tabs
            testID="plugins-view-tabs"
            orientation="horizontal"
            accessibilityLabel={t("settings.plugins.viewTabsA11y")}
            indicatorClass="inset-y-0.5 rounded-md bg-card shadow-xs"
            class="flex-row items-center rounded-lg border border-border bg-secondary p-0.5"
          >
            <Tab
              testID="plugins-tab-marketplace"
              selected={activeTab() === "marketplace"}
              accessibilityLabel={t("settings.plugins.tabMarketplace")}
              onPress={() => activeTab.set("marketplace")}
              class={`h-7 flex-row items-center gap-1.5 rounded-md px-3 focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
            >
              <Icon
                name="layout-grid"
                size={13}
                tone={activeTab() === "marketplace" ? "primary" : "muted"}
              />
              <Text
                class={`text-xs ${
                  activeTab() === "marketplace"
                    ? "font-semibold text-foreground"
                    : "font-medium text-muted-foreground"
                }`}
              >
                {t("settings.plugins.tabMarketplace")}
              </Text>
              <Text class="text-[11px] text-muted-foreground tabular-nums">
                {String(officialCatalog().length)}
              </Text>
            </Tab>

            <Tab
              testID="plugins-tab-installed"
              selected={activeTab() === "installed"}
              accessibilityLabel={t("settings.plugins.tabInstalled")}
              onPress={() => activeTab.set("installed")}
              class={`h-7 flex-row items-center gap-1.5 rounded-md px-3 focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
            >
              <Icon
                name="puzzle"
                size={13}
                tone={activeTab() === "installed" ? "primary" : "muted"}
              />
              <Text
                class={`text-xs ${
                  activeTab() === "installed"
                    ? "font-semibold text-foreground"
                    : "font-medium text-muted-foreground"
                }`}
              >
                {t("settings.plugins.tabInstalled")}
              </Text>
              <View
                class={`rounded-full px-1.5 py-0.5 ${
                  installedCount() > 0 ? "bg-primary/15" : "bg-muted"
                }`}
              >
                <Text
                  class={`text-[10px] font-semibold tabular-nums ${
                    installedCount() > 0 ? "text-primary" : "text-muted-foreground"
                  }`}
                >
                  {String(installedCount())}
                </Text>
              </View>
            </Tab>
            <Tab
              testID="plugins-tab-runtime"
              selected={activeTab() === "runtime"}
              accessibilityLabel={t("settings.plugins.runtime")}
              onPress={() => activeTab.set("runtime")}
              class={`h-7 flex-row items-center rounded-md px-3 focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
            >
              <Text class={`text-xs ${activeTab() === "runtime" ? "font-semibold text-foreground" : "font-medium text-muted-foreground"}`}>
                {t("settings.plugins.runtime")}
              </Text>
            </Tab>
          </Tabs>

          <View class="flex-row items-center gap-2">
            <Button
              testID="plugins-refresh-catalog-btn"
              label={t("settings.plugins.refreshCatalog")}
              icon="refresh-cw"
              variant="outline"
              size="sm"
              disabled={catalogRefreshing()}
              onPress={() => {
                void refreshInstalledPlugins();
                void refreshOfficialPluginCatalog();
              }}
            />

            <Menu
              align="end"
              trigger={
                <BaseButton
                  testID="plugins-local-menu-btn"
                  disabled={importing()}
                  accessibilityLabel={t("settings.plugins.localMenuA11y")}
                  class={`h-8 flex-row items-center gap-1.5 rounded-(--radius) border border-border bg-card px-2.5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                >
                  <Icon name="package" size={14} tone="muted" />
                  <Text class="text-xs font-medium text-foreground">
                    {t("settings.plugins.localMenuBtn")}
                  </Text>
                  <Icon name="chevron-down" size={12} tone="muted" />
                </BaseButton>
              }
            >
              <MenuItem
                label={t("settings.plugins.installArchiveBtn")}
                icon="package"
                onSelect={() => void handleImportArchive()}
              />
              <MenuItem
                label={t("settings.plugins.installFolderBtn")}
                icon="folder-open"
                onSelect={() => void handleImportFolder()}
              />
              <MenuSeparator />
              <MenuItem
                label={t("settings.plugins.openPluginsDir")}
                icon="folder"
                onSelect={() => void openPluginsDirectory()}
              />
            </Menu>
          </View>
        </View>

        <If when={migrations().length > 0 && activeTab() !== "runtime"}>
          <View testID="plugin-migration-panel" class="gap-3 rounded-xl border border-border bg-background/50 p-3.5">
            <View class="flex-row items-center gap-3">
              <Icon name="shield" size={18} tone="primary" />
              <View class="min-w-0 flex-1 gap-1">
                <Text class="text-[13px] font-semibold text-foreground">
                  {t("settings.plugins.migrationTitle", { count: migrations().length })}
                </Text>
                <Text class="text-xs text-muted-foreground">{t("settings.plugins.migrationHint")}</Text>
              </View>
              <If when={activeTab() !== "installed"}>
                <Button testID="plugin-migration-view" label={t("settings.plugins.migrationView")}
                  variant="outline" onPress={() => activeTab.set("installed")} />
              </If>
            </View>
            <If when={activeTab() === "installed"}>
              <Each of={migrations()} key={(m) => m.item.id}>
                {(migration) => {
                  const item = () => migration().item;
                  const name = () => localizedPluginText(item().name, item().nameZh);
                  const busy = () => isInstallingPlugin(item().id);
                  return (
                    <View class="flex-row items-center gap-3 border-t border-border pt-3">
                      <Icon name={resolvePluginIconName(item().icon)} size={16} tone="muted" />
                      <View class="min-w-0 flex-1 flex-row flex-wrap items-center gap-2">
                        <Text class="text-[13px] font-medium text-foreground">{name()}</Text>
                        <Text class="text-xs text-muted-foreground">
                          {migration().wasEnabled ? t("settings.plugins.migrationEnabled") : t("settings.plugins.migrationDisabled")}
                        </Text>
                      </View>
                      <Button testID={`plugin-migrate-${item().id}`} icon="download" size="xs" variant="outline"
                        label={busy() ? t("settings.plugins.installing") : t("settings.plugins.migrationUpdate")}
                        accessibilityLabel={t("settings.plugins.migrationUpdateA11y", { name: name() })}
                        disabled={busy()} onPress={() => void handleInstallOfficial(item())} />
                    </View>
                  );
                }}
              </Each>
            </If>
          </View>
        </If>

        {/* VIEW A: Categorized Plugin Marketplace */}
        <If when={activeTab() === "marketplace"}>
          <View testID="plugins-marketplace-view" class="gap-4">
            {/* Search & Category Filter Surface */}
            <View class="gap-3 rounded-xl border border-border bg-background/50 p-3.5">
              <View class="flex-row items-center gap-3">
                <View class="h-8 flex-1 flex-row items-center gap-1.5 rounded-lg border border-input bg-card px-2.5 focus-within:border-ring">
                  <Icon name="search" size={13} tone="muted" class="shrink-0" />
                  <Input
                    testID="plugins-marketplace-search"
                    value={searchQuery()}
                    onChange={(val) => searchQuery.set(val)}
                    placeholder={t("settings.plugins.searchPlaceholder")}
                    accessibilityLabel={t("settings.plugins.searchPlaceholder")}
                    returnKeyType="search"
                    class="h-6 flex-1 min-w-0 border-0 bg-transparent px-0 text-xs"
                  />
                  <If when={searchQuery().length > 0}>
                    <IconButton
                      testID="plugins-marketplace-search-clear"
                      icon="x"
                      size="xs"
                      accessibilityLabel={t("settings.plugins.clearSearch")}
                      onPress={() => searchQuery.set("")}
                      class="size-4 rounded-full"
                    />
                  </If>
                </View>

                <Text class="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {t("settings.plugins.resultCount", { count: filteredCatalog().length })}
                </Text>
              </View>

              {/* Category Filter Pills */}
              <Tabs
                testID="plugins-category-bar"
                orientation="horizontal"
                accessibilityLabel={t("settings.plugins.categoryTabsA11y")}
                class="flex-row flex-wrap items-center gap-1.5"
              >
                <Each of={MARKETPLACE_CATEGORIES} key={(c) => c.id}>
                  {(cat) => {
                    const selected = () => selectedCategory() === cat().id;
                    const count = () => categoryCount(cat().id);
                    return (
                      <Tab
                        testID={`plugins-category-${cat().id}`}
                        selected={selected()}
                        accessibilityLabel={`${cat().label()} (${count()})`}
                        onPress={() => selectedCategory.set(cat().id)}
                        class={`h-7 flex-row items-center gap-1.5 rounded-lg border px-2.5 focus-visible:outline-2 focus-visible:outline-ring ${
                          selected()
                            ? "border-primary bg-accent"
                            : "border-border bg-card hover:bg-muted"
                        } ${MOTION_CLASSES.hoverWash}`}
                      >
                        <Icon
                          name={cat().icon}
                          size={12}
                          tone={selected() ? "primary" : "muted"}
                        />
                        <Text
                          class={`text-xs ${
                            selected()
                              ? "font-semibold text-foreground"
                              : "font-medium text-muted-foreground"
                          }`}
                        >
                          {cat().label()}
                        </Text>
                        <Text class="text-[11px] text-muted-foreground tabular-nums">
                          {String(count())}
                        </Text>
                      </Tab>
                    );
                  }}
                </Each>
              </Tabs>
            </View>

            {/* Marketplace Cards (2-column balanced grid) */}
            <If
              when={catalogRows().length > 0}
              else={
                <View
                  testID="plugins-marketplace-empty"
                  class="items-center justify-center gap-2 rounded-xl border border-border bg-background/40 px-6 py-10"
                >
                  <View class="size-10 items-center justify-center rounded-full bg-muted">
                    <Icon
                      name={searchQuery().trim() ? "search" : "package"}
                      size={18}
                      tone="muted"
                    />
                  </View>
                  <Text class="text-xs font-semibold text-foreground">
                    {searchQuery().trim()
                      ? t("settings.plugins.emptySearchTitle")
                      : t("settings.plugins.emptyCategoryTitle")}
                  </Text>
                  <Text class="text-center text-xs text-muted-foreground">
                    {searchQuery().trim()
                      ? t("settings.plugins.emptySearchDesc")
                      : t("settings.plugins.emptyCategoryDesc")}
                  </Text>
                  <View class="flex-row items-center gap-2 pt-1">
                    <Button
                      testID="plugins-clear-filters-btn"
                      label={t("settings.plugins.clearFiltersBtn")}
                      variant="outline"
                      size="xs"
                      onPress={() => {
                        searchQuery.set("");
                        selectedCategory.set("all");
                      }}
                    />
                    <Button
                      label={t("settings.plugins.installArchiveBtn")}
                      icon="package"
                      variant="ghost"
                      size="xs"
                      onPress={() => void handleImportArchive()}
                    />
                  </View>
                </View>
              }
            >
              <View testID="official-plugins-group" class="gap-3">
                <Each of={catalogRows()} key={(r) => r.key}>
                  {(row) => (
                    <View class="flex-row items-stretch gap-3">
                      <MarketplacePluginCard
                        item={row().left}
                        onInstall={(it) => void handleInstallOfficial(it)}
                        onUninstall={(pl) => void handleUninstall(pl)}
                        onManage={() => configuringPluginId.set(row().left.id)}
                        onInspect={(it) => inspectedItem.set(it)}
                      />
                      <If
                        when={row().right}
                        else={<View class="flex-1 min-w-0" />}
                      >
                        {(rightItem) => (
                          <MarketplacePluginCard
                            item={rightItem()}
                            onInstall={(it) => void handleInstallOfficial(it)}
                            onUninstall={(pl) => void handleUninstall(pl)}
                            onManage={() => configuringPluginId.set(rightItem().id)}
                            onInspect={(it) => inspectedItem.set(it)}
                          />
                        )}
                      </If>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </View>
        </If>

        <If when={activeTab() === "runtime"}><PluginRuntime /></If>

        {/* VIEW B: Installed Plugins Manager */}
        <If when={activeTab() === "installed"}>
          <View testID="plugins-installed-view" class="gap-3">
            <If when={installedCount() > 0}>
              <View class="flex-row items-center justify-between px-0.5">
                <Text class="text-xs text-muted-foreground tabular-nums">
                  {t("settings.plugins.installedSummary", {
                    total: installedCount(),
                    enabled: enabledInstalledCount(),
                  })}
                </Text>
              </View>
            </If>

            <If
              when={installedCount() > 0}
              else={
                <View
                  testID="plugins-empty-installed"
                  class="items-center justify-center gap-2 rounded-xl border border-border bg-background/40 px-6 py-10"
                >
                  <View class="size-10 items-center justify-center rounded-full bg-muted">
                    <Icon name="puzzle" size={18} tone="muted" />
                  </View>
                  <Text class="text-xs font-semibold text-foreground">
                    {t("settings.plugins.emptyInstalledTitle")}
                  </Text>
                  <Text class="text-center text-xs text-muted-foreground">
                    {t("settings.plugins.emptyInstalledDesc")}
                  </Text>
                  <View class="flex-row items-center gap-2 pt-1">
                    <Button
                      testID="plugins-go-marketplace-btn"
                      label={t("settings.plugins.browseMarketplaceBtn")}
                      icon="layout-grid"
                      variant="primary"
                      size="xs"
                      onPress={() => activeTab.set("marketplace")}
                    />
                    <Button
                      label={t("settings.plugins.installArchiveBtn")}
                      icon="package"
                      variant="outline"
                      size="xs"
                      onPress={() => void handleImportArchive()}
                    />
                  </View>
                </View>
              }
            >
              <View testID="installed-plugins-group" class="gap-3">
                <Each of={installedPlugins()} key={(p) => p.id}>
                  {(plugin) => {
                    const m = () => plugin().manifest;
                    const settingsList = () => m().contributes?.settings ?? [];
                    const previewExts = () =>
                      (m().contributes?.previewers ?? []).flatMap((pr) => pr.extensions);
                    const pendingUpdate = () => findCatalogUpdate(plugin());
                    const updating = () => isInstallingPlugin(plugin().id);

                    return (
                      <View
                        testID={`installed-plugin-${plugin().id}`}
                        class="gap-3 rounded-xl border border-border bg-background/50 p-4"
                      >
                        <View class="flex-row items-start justify-between gap-3">
                          <View class="flex-1 min-w-0 flex-row items-start gap-3">
                            <View class="size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-card">
                              <Icon
                                name={resolvePluginIconName(m().icon)}
                                size={16}
                                tone={plugin().enabled ? "primary" : "muted"}
                              />
                            </View>
                            <View class="flex-1 min-w-0 gap-1">
                              <InstalledPluginHeading manifest={m()} />
                              <View class="flex-row flex-wrap items-center gap-1.5 pt-0.5">
                                <If when={m().sandbox === "selected-files-v1"}>
                                  <Badge label={t("settings.plugins.sandboxFiles")} tone="muted" />
                                </If>
                                <Each of={m().permissions ?? []} key={(perm) => perm}>
                                  {(perm) => (
                                    <Badge label={permissionLabel(perm())} tone="muted" />
                                  )}
                                </Each>
                                <Each of={previewExts()} key={(ext) => ext}>
                                  {(ext) => (
                                    <Badge label={`.${ext().toLowerCase()}`} tone="muted" />
                                  )}
                                </Each>
                              </View>
                            </View>
                          </View>

                          <View class="flex-row items-center gap-2 shrink-0">
                            <If when={pendingUpdate()}>
                              {(upd) => (
                                <Button
                                  label={
                                    updating()
                                      ? t("settings.plugins.installing")
                                      : t("settings.plugins.updateToVersion", {
                                          version: upd().version,
                                        })
                                  }
                                  icon="download"
                                  variant="primary"
                                  size="xs"
                                  disabled={updating()}
                                  onPress={() => void handleInstallOfficial(upd())}
                                />
                              )}
                            </If>
                            <If when={hasPluginSettings(plugin())}>
                              <IconButton
                                testID={`plugin-open-settings-btn-${plugin().id}`}
                                icon="settings"
                                iconTone="muted"
                                size="sm"
                                accessibilityLabel={t("settings.plugins.settingsBtn")}
                                tooltip={t("settings.plugins.settingsBtn")}
                                onPress={() => configuringPluginId.set(plugin().id)}
                              />
                            </If>
                            <Switch
                              testID={`plugin-enable-switch-${plugin().id}`}
                              checked={plugin().enabled}
                              onChange={({ checked }) => setPluginEnabled(plugin().id, checked)}
                              accessibilityLabel={t("settings.plugins.toggleA11y", {
                                name: localizedPluginText(m().name, m().nameZh),
                              })}
                              trackClass={SWITCH_TRACK_CLASS}
                              thumbClass={SWITCH_THUMB_CLASS}
                            />
                            <IconButton
                              testID={`plugin-uninstall-btn-${plugin().id}`}
                              icon="trash-2"
                              size="sm"
                              accessibilityLabel={t("settings.plugins.uninstallA11y", {
                                name: localizedPluginText(m().name, m().nameZh),
                              })}
                              onPress={() => void handleUninstall(plugin())}
                            />
                          </View>
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>
          </View>
        </If>
            </View>
          }
        >
          {(plugin) => {
            const m = () => plugin().manifest;
            const settingsList = () => m().contributes?.settings ?? [];
            return (
              <View testID="plugin-settings-subpage" class="gap-4">
                {/* Back Navigation Row */}
                <View class="flex-row items-center justify-between gap-3">
                  <Button
                    testID="plugin-settings-back-btn"
                    label={
                      activeTab() === "marketplace"
                        ? t("settings.plugins.backToMarketplace")
                        : t("settings.plugins.backToInstalled")
                    }
                    icon="arrow-left"
                    variant="ghost"
                    size="sm"
                    onPress={() => configuringPluginId.set(null)}
                  />
                  <View class="flex-row items-center gap-2">
                    <Switch
                      testID={`plugin-subpage-enable-switch-${plugin().id}`}
                      checked={plugin().enabled}
                      onChange={({ checked }) => setPluginEnabled(plugin().id, checked)}
                      accessibilityLabel={t("settings.plugins.toggleA11y", {
                        name: localizedPluginText(m().name, m().nameZh),
                      })}
                      trackClass={SWITCH_TRACK_CLASS}
                      thumbClass={SWITCH_THUMB_CLASS}
                    />
                    <IconButton
                      icon="trash-2"
                      size="sm"
                      accessibilityLabel={t("settings.plugins.uninstallA11y", {
                        name: localizedPluginText(m().name, m().nameZh),
                      })}
                      onPress={() => void handleUninstall(plugin())}
                    />
                  </View>
                </View>

                {/* Plugin Identity Banner */}
                <View class="flex-row items-start gap-3.5 rounded-xl border border-border bg-background/50 p-4">
                  <View class="size-11 shrink-0 items-center justify-center rounded-xl border border-border bg-card">
                    <Icon
                      name={resolvePluginIconName(m().icon)}
                      size={20}
                      tone={plugin().enabled ? "primary" : "muted"}
                    />
                  </View>
                  <View class="flex-1 min-w-0 gap-1">
                    <InstalledPluginHeading manifest={m()} detail />
                  </View>
                </View>

                {/* Full-Width Plugin Settings Section */}
                <View class="gap-2.5">
                  <Text class="text-sm font-semibold text-foreground">
                    {t("settings.plugins.pluginSettingsTitle")}
                  </Text>

                  <If
                    when={plugin().enabled}
                    else={
                      <View class="flex-row items-center justify-between gap-4 rounded-xl border border-border bg-background/40 px-4 py-4">
                        <Text class="flex-1 text-xs text-muted-foreground">
                          {t("settings.plugins.disabledSettingsHint")}
                        </Text>
                        <Button
                          label={t("settings.plugins.enablePluginBtn")}
                          variant="primary"
                          size="xs"
                          onPress={() => setPluginEnabled(plugin().id, true)}
                        />
                      </View>
                    }
                  >
                    <View class="gap-3">
                      <If when={plugin().id === OFFICIAL_SMART_ORGANIZE_PLUGIN_ID && tidyEnabled()}>
                        <SmartOrganizePluginSettings />
                      </If>
                      <If
                        when={isOfficialPreviewPackId(plugin().id)}
                        else={
                          <If
                            when={plugin().id === OFFICIAL_GIT_PLUGIN_ID || plugin().id === OFFICIAL_SMART_COLLECTIONS_PLUGIN_ID}
                            else={
                              <If
                                when={plugin().id === OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID}
                                else={
                                  <If
                                    when={settingsList().length > 0}
                                    else={
                                      <View class="rounded-xl border border-border bg-background/40 px-4 py-4">
                                        <Text class="text-xs text-muted-foreground">
                                          {t("settings.plugins.noPluginSettingsHint")}
                                        </Text>
                                      </View>
                                    }
                                  >
                                    <View class="overflow-hidden rounded-xl border border-border bg-background/50">
                                      <Each of={settingsList()} key={(s) => s.key}>
                                        {(schema, idx) => (
                                          <View
                                            class={`flex-row items-center justify-between gap-4 px-4 py-3 ${
                                              idx() < settingsList().length - 1
                                                ? "border-b border-border/60"
                                                : ""
                                            }`}
                                          >
                                            <View class="flex-1 min-w-0 gap-0.5">
                                              <Text class="text-[13px] font-medium text-foreground">
                                                {localizedPluginText(schema().title, schema().titleZh)}
                                              </Text>
                                              <If
                                                when={localizedPluginText(
                                                  schema().description,
                                                  schema().descriptionZh,
                                                )}
                                              >
                                                {(d) => (
                                                  <Text class="text-xs text-muted-foreground">{d()}</Text>
                                                )}
                                              </If>
                                            </View>
                                            <PluginSettingControl plugin={plugin()} schema={schema()} />
                                          </View>
                                        )}
                                      </Each>
                                    </View>
                                  </If>
                                }
                              >
                                <AmbientWallpaperPluginSettings />
                              </If>
                            }
                          >
                            <If when={plugin().id === OFFICIAL_SMART_COLLECTIONS_PLUGIN_ID} else={<GitPluginSettings />}>
                              <SmartCollectionsPluginSettings />
                            </If>
                          </If>
                        }
                      >
                        <View class="gap-3">
                          <Model3dPluginSettings />
                          <If when={settingsList().filter((s) => s.key !== "detail").length > 0}>
                            <View class="overflow-hidden rounded-xl border border-border bg-background/50">
                              <Each
                                of={settingsList().filter((s) => s.key !== "detail")}
                                key={(s) => s.key}
                              >
                                {(schema, idx) => (
                                  <View
                                    class={`flex-row items-center justify-between gap-4 px-4 py-3 ${
                                      idx() <
                                      settingsList().filter((s) => s.key !== "detail").length - 1
                                        ? "border-b border-border/60"
                                        : ""
                                    }`}
                                  >
                                    <View class="flex-1 min-w-0 gap-0.5">
                                      <Text class="text-[13px] font-medium text-foreground">
                                        {localizedPluginText(schema().title, schema().titleZh)}
                                      </Text>
                                      <If
                                        when={localizedPluginText(
                                          schema().description,
                                          schema().descriptionZh,
                                        )}
                                      >
                                        {(d) => (
                                          <Text class="text-xs text-muted-foreground">{d()}</Text>
                                        )}
                                      </If>
                                    </View>
                                    <PluginSettingControl plugin={plugin()} schema={schema()} />
                                  </View>
                                )}
                              </Each>
                            </View>
                          </If>
                        </View>
                      </If>
                    </View>
                  </If>
                </View>
              </View>
            );
          }}
        </If>

        {/* Plugin Detail Inspection Dialog (always mounted so BaseDialog handles Escape & fade cleanly) */}
        <Dialog
          open={inspectedItem() !== null}
          onOpenChange={(open) => {
            if (!open) inspectedItem.set(null);
          }}
          testID="plugin-detail-dialog"
          title={
            inspectedItem()
              ? localizedPluginText(inspectedItem()!.name, inspectedItem()!.nameZh)
              : ""
          }
          description={
            inspectedItem() ? `v${inspectedItem()!.version} · ${inspectedItem()!.id}` : undefined
          }
          class="w-[460px]"
          footer={
            <If when={inspectedItem()}>
              {(item) => {
                const installed = () => getInstalledPlugin(item().id);
                const busy = () => isInstallingPlugin(item().id);
                const hasUpdate = () => {
                  const inst = installed();
                  return needsPluginMigration(item().id) || Boolean(inst && inst.manifest.version !== item().version);
                };
                return (
                  <View class="flex-row items-center gap-2">
                    <Button
                      testID="plugin-detail-close-btn"
                      label={t("settings.plugins.closeBtn")}
                      variant="outline"
                      size="sm"
                      onPress={() => inspectedItem.set(null)}
                    />
                    <Button
                      testID="plugin-detail-install-btn"
                      label={
                        !installed() || hasUpdate()
                          ? busy()
                            ? t("settings.plugins.installing")
                            : hasUpdate()
                              ? t(needsPluginMigration(item().id) ? "settings.plugins.migrationUpdate" : "settings.plugins.updateBtn")
                              : hasLocalOfficialPluginPackage(item())
                                ? t("settings.plugins.installBtn")
                                : t("settings.plugins.downloadBtn")
                          : t("settings.plugins.settingsBtn")
                      }
                      icon={
                        !installed() || hasUpdate()
                          ? hasLocalOfficialPluginPackage(item()) && !hasUpdate()
                            ? "package"
                            : "download"
                          : "settings"
                      }
                      variant="primary"
                      size="sm"
                      disabled={(!installed() || hasUpdate()) && busy()}
                      onPress={() => {
                        if (!installed() || hasUpdate()) {
                          void handleInstallOfficial(item());
                        } else {
                          const targetId = item().id;
                          inspectedItem.set(null);
                          configuringPluginId.set(targetId);
                        }
                      }}
                    />
                  </View>
                );
              }}
            </If>
          }
        >
          <If when={inspectedItem()}>
            {(item) => {
              const local = () => getInstalledPlugin(item().id)?.manifest;
              const pkgSize = () =>
                formatPackageSize(getCatalogPackageForCurrentPlatform(item())?.size);
              return (
                <View class="gap-3.5">
                  <Text class="text-xs leading-relaxed text-foreground">
                    {localizedPluginText(item().description, item().descriptionZh)}
                  </Text>

                  {/* Structured Metadata */}
                  <View class="gap-2 rounded-lg border border-border bg-background/60 p-3">
                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-xs text-muted-foreground">
                        {t("settings.plugins.detailAuthor")}
                      </Text>
                      <Text class="text-xs font-medium text-foreground">{item().author}</Text>
                    </View>
                    <View class="flex-row flex-wrap items-center justify-between gap-2">
                      <Text class="text-xs text-muted-foreground">
                        {local() ? t("settings.plugins.installedSignature", { version: local()!.version })
                          : t("settings.plugins.signatureLabel")}
                      </Text>
                      <If when={local()} else={
                        <Text class="text-xs text-muted-foreground">{t("settings.plugins.signaturePending")}</Text>
                      }>
                        {(manifest) => <PluginTrustBadge testID="plugin-detail-trust" manifest={manifest()} />}
                      </If>
                    </View>
                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-xs text-muted-foreground">
                        {t("settings.plugins.detailCategory")}
                      </Text>
                      <Text class="text-xs font-medium text-foreground">
                        {categoryLabel(item().category)}
                      </Text>
                    </View>
                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-xs text-muted-foreground">
                        {t("settings.plugins.detailRuntime")}
                      </Text>
                      <Text class="text-xs font-medium text-foreground">
                        {item().runtime === "sidecar"
                          ? t("settings.plugins.runtimeSidecar")
                          : t("settings.plugins.runtimeScript")}
                      </Text>
                    </View>
                    <If when={pkgSize()}>
                      {(sz) => (
                        <View class="flex-row items-center justify-between gap-2">
                          <Text class="text-xs text-muted-foreground">
                            {t("settings.plugins.detailPackageSize")}
                          </Text>
                          <Text class="text-xs font-medium text-foreground tabular-nums">
                            {sz()}
                          </Text>
                        </View>
                      )}
                    </If>
                  </View>

                  {/* Permissions */}
                  <View class="gap-1.5">
                    <View class="flex-row items-center gap-1.5">
                      <Icon name="shield" size={12} tone="muted" />
                      <Text class="text-xs font-medium text-foreground">
                        {t("settings.plugins.detailPermissions")}
                      </Text>
                    </View>
                    <If
                      when={(item().permissions ?? []).length > 0}
                      else={
                        <Text class="text-xs text-muted-foreground">
                          {t("settings.plugins.detailNoPermissions")}
                        </Text>
                      }
                    >
                      <View class="flex-row flex-wrap items-center gap-1.5">
                        <Each of={item().permissions ?? []} key={(perm) => perm}>
                          {(perm) => <Badge label={permissionLabel(perm())} tone="muted" />}
                        </Each>
                      </View>
                    </If>
                  </View>

                  {/* Supported Extensions (if previewer) */}
                  <If when={(item().extensions ?? []).length > 0}>
                    <View class="gap-1.5">
                      <Text class="text-xs font-medium text-foreground">
                        {t("settings.plugins.detailExtensions")}
                      </Text>
                      <View class="flex-row flex-wrap items-center gap-1.5">
                        <Each of={item().extensions ?? []} key={(ext) => ext}>
                          {(ext) => <Badge label={`.${ext().toLowerCase()}`} tone="muted" />}
                        </Each>
                      </View>
                    </View>
                  </If>
                </View>
              );
            }}
          </If>
        </Dialog>
      </View>
    </If>
  );
}
