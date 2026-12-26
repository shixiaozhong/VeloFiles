import { SearchField } from "../../ui/SearchField";
import { choiceHover, choicePress, choiceStyle, compactPress, containerShape, focusRing, panelStyle, rowFeedback, rowShape, segmentStyle, segmentTrack } from "../../ui/chrome";
// Official plugin catalog, installed plugin settings and runtime activity.
import { cleanup, computed, effect, keymap, linkedSignal, signal, View } from "nsh";
import { Button as BaseButton, Tab, Tabs } from "nsh/base";
import { t } from "../../i18n";
import {
  PluginReviewCancelled,
  catalogRefreshing,
  catalogUnavailable,
  dismissToast,
  getCatalogPackageForCurrentPlatform,
  getInstalledPlugin,
  getPluginSettingValue,
  hasLocalOfficialPluginPackage,
  hasNewerPlugin,
  inferPluginCategory,
  installedPlugins,
  installOfficialPlugin,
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
  Switch,
  Badge,
  Button,
  Dialog,
  Icon,
  IconButton,
  Input,
  Text,
  type IconName,
} from "../../ui";
import { AmbientWallpaperPluginSettings } from "./AmbientWallpaperPluginSettings";
import { permissionLabel, PluginNameWithVersion, sandboxLabel } from "./PluginAccessDialog";
import { PluginBetaBadge } from "./PluginBetaBadge";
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
  SettingSelect,
  requestedSettingsEntry,
  type PluginCategoryFilter,
  type PluginsViewTab,
  type ShowCardFn,
} from "./settingsShared";


interface CategoryMeta {
  id: PluginCategoryFilter;
  icon: IconName;
  label: () => string;
}

const PLUGIN_CATEGORIES: CategoryMeta[] = [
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

function pluginVersionLabel(plugin: Pick<PluginManifest, "version" | "beta">) {
  return plugin.beta === true ? `${plugin.version} Beta` : plugin.version;
}

function InstalledPluginHeading(props: { manifest: PluginManifest; detail?: boolean }) {
  const m = () => props.manifest;
  const metadata = () => [
    `v${m().version}`,
    categoryLabel(inferPluginCategory(m())),
  ].join(" · ");
  return (
    <View class="gap-1">
      <View class="flex-row flex-wrap items-center gap-1.5">
        <Text variant={props.detail ? "section" : "body"} class="text-foreground">
          {localizedPluginText(m().name, m().nameZh)}
        </Text>
        <PluginBetaBadge beta={m().beta} />
        <PluginTrustBadge testID={`plugin-trust-${m().id}`} manifest={m()} />
      </View>
      <Text variant="caption" class="text-muted-foreground tabular-nums">{metadata()}</Text>
      <If when={localizedPluginText(m().description, m().descriptionZh)}>
        {(desc) => <Text variant="detail" class="text-muted-foreground">{desc()}</Text>}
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
    item.beta === true ? "beta 测试版" : "",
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
        onCheckedChange={(checked) =>
          setPluginSettingValue(props.plugin.id, props.schema.key, checked)
        }
        accessibilityLabel={localizedPluginText(props.schema.title, props.schema.titleZh)}
      />
    );
  }

  if (props.schema.type === "select" && Array.isArray(props.schema.options)) {
    const options = props.schema.options.map((option) => ({
      id: option.value,
      label: () => localizedPluginText(option.label, option.labelZh),
    }));
    const selected = () => String(currentVal() ?? "");
    return (
      <SettingSelect
        testID={`plugin-setting-${props.plugin.id}-${props.schema.key}`}
        accessibilityLabel={localizedPluginText(props.schema.title, props.schema.titleZh)}
        value={options.some((option) => option.id === selected()) ? selected() : options[0]?.id ?? selected()}
        options={options}
        onChange={(value) => setPluginSettingValue(props.plugin.id, props.schema.key, value)}
      />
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
      class="h-7 w-44"
    />
  );
}

function CatalogPluginCard(props: {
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
    return needsPluginMigration(props.item.id) || Boolean(inst && hasNewerPlugin(inst.manifest.version, props.item));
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
      style={panelStyle("card")}
      class="flex-1 min-w-0 justify-between gap-3 border p-4"
    >
      <View class="gap-2.5">
        {/* Card Header */}
        <View class="flex-row items-start gap-3">
          <View style={containerShape()} class="size-10 shrink-0 items-center justify-center border border-border bg-card">
            <Icon name={resolvePluginIconName(props.item.icon)} size={18} tone="primary" />
          </View>
          <View class="flex-1 min-w-0 gap-0.5">
            <View class="flex-row items-center gap-1.5">
              <Text class="min-w-0 shrink truncate font-semibold text-foreground">
                {localizedPluginText(props.item.name, props.item.nameZh)}
              </Text>
              <PluginBetaBadge beta={props.item.beta} />
              <If when={hasUpdate() ? null : installed()?.manifest}>
                {(manifest) => <PluginTrustBadge testID={`catalog-trust-${props.item.id}`} manifest={manifest()} />}
              </If>
            </View>
            <Text variant="caption" class="truncate text-muted-foreground tabular-nums">
              {metaLine()}
            </Text>
          </View>
        </View>

        {/* Description */}
        <Text variant="detail" class="leading-relaxed text-muted-foreground">
          {localizedPluginText(props.item.description, props.item.descriptionZh)}
        </Text>

        <If when={(props.item.extensions ?? []).length > 0 || (props.item.actionsCount ?? 0) > 0}>
          <View class="flex-row flex-wrap items-center gap-1.5">
            <Each of={(props.item.extensions ?? []).slice(0, 6)} key={(ext) => ext}>
              {(ext) => <Badge label={`.${ext().toLowerCase()}`} tone="muted" />}
            </Each>
            <If when={(props.item.extensions ?? []).length === 0}>
              <Badge
                label={t("settings.plugins.capabilityActions", {
                  count: props.item.actionsCount ?? 0,
                })}
                tone="muted"
              />
            </If>
          </View>
        </If>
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
                style={{ ...rowShape(), ...compactPress().transition }}
                activeStyle={compactPress().activeStyle}
                focusVisibleStyle={focusRing()}
                class={`h-6 min-w-[56px] flex-row items-center justify-center gap-1 px-2 ${
                  showUninstall() ? "bg-destructive/15" : "bg-success/15"
                }`}
              >
                <If when={showUninstall()}>
                  <Icon name="trash-2" size={11} tone="destructive" />
                </If>
                <Text
                  variant="detail" class={`font-medium ${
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
  let lastActiveTab: PluginsViewTab = initialPluginsState?.activeTab ?? "catalog";
  const activeTab = linkedSignal<PluginsViewTab>(() => {
    const req = requestedSettingsEntry();
    const reqSeq = req?.seq ?? 0;
    if (req && req.section === "plugins" && reqSeq !== prevTabReqSeq) {
      prevTabReqSeq = reqSeq;
      lastActiveTab = "catalog";
      return "catalog";
    }
    prevTabReqSeq = reqSeq;
    return lastActiveTab;
  });

  const selectedCategory = signal<PluginCategoryFilter>(
    initialPluginsState?.selectedCategory ?? "all",
  );
  const searchQuery = signal(initialPluginsState?.searchQuery ?? "");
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

  effect(() => {
    if (!props.showCard("plugins", PLUGINS_KEYWORDS)) return;
    queueMicrotask(() => {
      void refreshInstalledPlugins();
      void refreshOfficialPluginCatalog(true);
    });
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

  const categoryCount = (cat: PluginCategoryFilter): number => {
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
    if (!match || !hasNewerPlugin(plugin.manifest.version, match)) return null;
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
              {/* Plugin views and refresh */}
              <View class="flex-row flex-wrap items-center justify-between gap-3">
          <Tabs
            testID="plugins-view-tabs"
            orientation="horizontal"
            accessibilityLabel={t("settings.plugins.viewTabsA11y")}
            indicatorClass="inset-y-0.5"
            indicatorStyle={segmentStyle(true)}
            style={segmentTrack()}
            class="flex-row items-center border border-border p-0.5"
          >
            <Tab
              testID="plugins-tab-catalog"
              selected={activeTab() === "catalog"}
              accessibilityLabel={t("settings.plugins.browsePlugins")}
              onPress={() => activeTab.set("catalog")}
              focusVisibleStyle={focusRing()}
              style={segmentStyle(false)}
              class={`h-7 flex-row items-center gap-1.5 px-3 ${activeTab() === "catalog" ? "" : rowFeedback()}`}
            >
              <Icon
                name="layout-grid"
                size={13}
                tone={activeTab() === "catalog" ? "primary" : "muted"}
              />
              <Text
                variant="control" class={`${
                  activeTab() === "catalog"
                    ? "font-semibold text-foreground"
                    : "font-medium text-muted-foreground"
                }`}
              >
                {t("settings.plugins.browsePlugins")}
              </Text>
              <Text variant="caption" class="text-muted-foreground tabular-nums">
                {String(officialCatalog().length)}
              </Text>
            </Tab>

            <Tab
              testID="plugins-tab-installed"
              selected={activeTab() === "installed"}
              accessibilityLabel={t("settings.plugins.tabInstalled")}
              onPress={() => activeTab.set("installed")}
              focusVisibleStyle={focusRing()}
              style={segmentStyle(false)}
              class={`h-7 flex-row items-center gap-1.5 px-3 ${activeTab() === "installed" ? "" : rowFeedback()}`}
            >
              <Icon
                name="puzzle"
                size={13}
                tone={activeTab() === "installed" ? "primary" : "muted"}
              />
              <Text
                variant="control" class={`${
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
                  variant="caption" class={`font-semibold tabular-nums ${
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
              focusVisibleStyle={focusRing()}
              style={segmentStyle(false)}
              class={`h-7 flex-row items-center px-3 ${activeTab() === "runtime" ? "" : rowFeedback()}`}
            >
              <Text variant="control" class={`${activeTab() === "runtime" ? "font-semibold text-foreground" : "font-medium text-muted-foreground"}`}>
                {t("settings.plugins.runtime")}
              </Text>
            </Tab>
          </Tabs>

          <Button
            testID="plugins-refresh-catalog-btn"
            label={t(catalogRefreshing() ? "settings.plugins.checkingUpdates" : "settings.plugins.refreshCatalog")}
            icon="refresh-cw"
            variant="outline"
            size="sm"
            disabled={catalogRefreshing()}
            onPress={() => {
              void refreshInstalledPlugins();
              void refreshOfficialPluginCatalog();
            }}
          />
        </View>

        <If when={catalogUnavailable() && !catalogRefreshing() && activeTab() !== "runtime"}>
          <Text variant="detail" class="text-muted-foreground">{t("settings.plugins.catalogUnavailable")}</Text>
        </If>

        <If when={migrations().length > 0 && activeTab() !== "runtime"}>
          <View testID="plugin-migration-panel" style={panelStyle("card")} class="gap-3 border p-3.5">
            <View class="flex-row items-center gap-3">
              <Icon name="shield" size={18} tone="primary" />
              <View class="min-w-0 flex-1 gap-1">
                <Text class="font-semibold text-foreground">
                  {t("settings.plugins.migrationTitle", { count: migrations().length })}
                </Text>
                <Text variant="detail" class="text-muted-foreground">{t("settings.plugins.migrationHint")}</Text>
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
                        <Text variant="setting" class="text-foreground">{name()}</Text>
                        <PluginBetaBadge beta={item().beta} />
                        <Text variant="detail" class="text-muted-foreground">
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

        {/* VIEW A: Official plugin catalog */}
        <If when={activeTab() === "catalog"}>
          <View testID="plugins-catalog-view" class="gap-4">
            {/* Search & Category Filter Surface */}
            <View style={panelStyle("card")} class="gap-3 border p-3.5">
              <View class="flex-row items-center gap-3">
                <View class="flex-1 min-w-0">
                  <SearchField
                    testID="plugins-catalog-search"
                    value={searchQuery()}
                    onChange={(val) => searchQuery.set(val)}
                    onClear={() => searchQuery.set("")}
                    placeholder={t("settings.plugins.searchPlaceholder")}
                    clearLabel={t("settings.plugins.clearSearch")}
                    clearTestID="plugins-catalog-search-clear"
                  />
                </View>

                <Text variant="detail" class="shrink-0 text-muted-foreground tabular-nums">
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
                <Each of={PLUGIN_CATEGORIES} key={(c) => c.id}>
                  {(cat) => {
                    const selected = () => selectedCategory() === cat().id;
                    const count = () => categoryCount(cat().id);
                    return (
                      <Tab
                        testID={`plugins-category-${cat().id}`}
                        selected={selected()}
                        accessibilityLabel={`${cat().label()} (${count()})`}
                        onPress={() => selectedCategory.set(cat().id)}
                        style={choiceStyle(selected())}
                        activeStyle={choicePress(!selected())}
                        hoverStyle={choiceHover(!selected())}
                        focusVisibleStyle={focusRing()}
                        class="h-7 flex-row items-center gap-1.5 border px-2.5"
                      >
                        <Icon
                          name={cat().icon}
                          size={12}
                          tone={selected() ? "primary" : "muted"}
                        />
                        <Text
                          variant="control" class={`${
                            selected()
                              ? "font-semibold text-foreground"
                              : "font-medium text-muted-foreground"
                          }`}
                        >
                          {cat().label()}
                        </Text>
                        <Text variant="caption" class="text-muted-foreground tabular-nums">
                          {String(count())}
                        </Text>
                      </Tab>
                    );
                  }}
                </Each>
              </Tabs>
            </View>

            {/* Catalog cards (2-column balanced grid) */}
            <If
              when={catalogRows().length > 0}
              else={
                <View
                  testID="plugins-catalog-empty"
                  style={panelStyle("card")}
                  class="items-center justify-center gap-2 border px-6 py-10"
                >
                  <View class="size-10 items-center justify-center rounded-full bg-muted">
                    <Icon
                      name={searchQuery().trim() ? "search" : "package"}
                      size={18}
                      tone="muted"
                    />
                  </View>
                  <Text variant="section" class="text-foreground">
                    {searchQuery().trim()
                      ? t("settings.plugins.emptySearchTitle")
                      : t("settings.plugins.emptyCategoryTitle")}
                  </Text>
                  <Text variant="detail" class="text-center text-muted-foreground">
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
                  </View>
                </View>
              }
            >
              <View testID="official-plugins-group" class="gap-3">
                <Each of={catalogRows()} key={(r) => r.key}>
                  {(row) => (
                    <View class="flex-row items-stretch gap-3">
                      <CatalogPluginCard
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
                          <CatalogPluginCard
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
                <Text variant="detail" class="text-muted-foreground tabular-nums">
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
                  style={panelStyle("card")}
                  class="items-center justify-center gap-2 border px-6 py-10"
                >
                  <View class="size-10 items-center justify-center rounded-full bg-muted">
                    <Icon name="puzzle" size={18} tone="muted" />
                  </View>
                  <Text variant="section" class="text-foreground">
                    {t("settings.plugins.emptyInstalledTitle")}
                  </Text>
                  <Text variant="detail" class="text-center text-muted-foreground">
                    {t("settings.plugins.emptyInstalledDesc")}
                  </Text>
                  <View class="flex-row items-center gap-2 pt-1">
                    <Button
                      testID="plugins-go-catalog-btn"
                      label={t("settings.plugins.browsePlugins")}
                      icon="layout-grid"
                      variant="primary"
                      size="xs"
                      onPress={() => activeTab.set("catalog")}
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
                        style={panelStyle("card")}
                        class="gap-3 border p-4"
                      >
                        <View class="flex-row items-start justify-between gap-3">
                          <View class="flex-1 min-w-0 flex-row items-start gap-3">
                            <View style={rowShape()} class="size-9 shrink-0 items-center justify-center border border-border bg-card">
                              <Icon
                                name={resolvePluginIconName(m().icon)}
                                size={16}
                                tone={plugin().enabled ? "primary" : "muted"}
                              />
                            </View>
                            <View class="flex-1 min-w-0 gap-1">
                              <InstalledPluginHeading manifest={m()} />
                              <View class="flex-row flex-wrap items-center gap-1.5 pt-0.5">
                                <If when={m().sandbox}>
                                  <Badge label={sandboxLabel(m().sandbox)} tone="muted" />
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
                                          version: pluginVersionLabel(upd()),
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
                              onCheckedChange={(checked) => setPluginEnabled(plugin().id, checked)}
                              accessibilityLabel={t("settings.plugins.toggleA11y", {
                                name: localizedPluginText(m().name, m().nameZh),
                              })}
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
                      activeTab() === "catalog"
                        ? t("settings.plugins.backToCatalog")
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
                      onCheckedChange={(checked) => setPluginEnabled(plugin().id, checked)}
                      accessibilityLabel={t("settings.plugins.toggleA11y", {
                        name: localizedPluginText(m().name, m().nameZh),
                      })}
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
                <View style={panelStyle("card")} class="flex-row items-start gap-3.5 border p-4">
                  <View style={containerShape()} class="size-11 shrink-0 items-center justify-center border border-border bg-card">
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
                  <Text variant="section" class="text-foreground">
                    {t("settings.plugins.pluginSettingsTitle")}
                  </Text>

                  <If
                    when={plugin().enabled}
                    else={
                      <View style={panelStyle("card")} class="flex-row items-center justify-between gap-4 border px-4 py-4">
                        <Text variant="detail" class="flex-1 text-muted-foreground">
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
                                      <View style={panelStyle("card")} class="border px-4 py-4">
                                        <Text variant="detail" class="text-muted-foreground">
                                          {t("settings.plugins.noPluginSettingsHint")}
                                        </Text>
                                      </View>
                                    }
                                  >
                                    <View style={panelStyle("card")} class="overflow-hidden border">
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
                                              <Text variant="setting" class="text-foreground">
                                                {localizedPluginText(schema().title, schema().titleZh)}
                                              </Text>
                                              <If
                                                when={localizedPluginText(
                                                  schema().description,
                                                  schema().descriptionZh,
                                                )}
                                              >
                                                {(d) => (
                                                  <Text variant="detail" class="text-muted-foreground">{d()}</Text>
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
                            <View style={panelStyle("card")} class="overflow-hidden border">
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
                                      <Text variant="setting" class="text-foreground">
                                        {localizedPluginText(schema().title, schema().titleZh)}
                                      </Text>
                                      <If
                                        when={localizedPluginText(
                                          schema().description,
                                          schema().descriptionZh,
                                        )}
                                      >
                                        {(d) => (
                                          <Text variant="detail" class="text-muted-foreground">{d()}</Text>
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
          title={inspectedItem()
            ? `${localizedPluginText(inspectedItem()!.name, inspectedItem()!.nameZh)} v${pluginVersionLabel(inspectedItem()!)}`
            : ""}
          heading={
            <If when={inspectedItem()}>
              {(item) => <PluginNameWithVersion plugin={item()} detail />}
            </If>
          }
          width={460}
          footer={
            <If when={inspectedItem()}>
              {(item) => {
                const installed = () => getInstalledPlugin(item().id);
                const busy = () => isInstallingPlugin(item().id);
                const hasUpdate = () => {
                  const inst = installed();
                  return needsPluginMigration(item().id) || Boolean(inst && hasNewerPlugin(inst.manifest.version, item()));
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
                  <Text class="leading-relaxed text-foreground">
                    {localizedPluginText(item().description, item().descriptionZh)}
                  </Text>

                  {/* Structured Metadata */}
                  <View style={rowShape()} class="gap-2 border border-border bg-background/60 p-3">
                    <View class="flex-row items-center justify-between gap-2">
                      <Text variant="detail" class="text-muted-foreground">
                        {t("settings.plugins.detailAuthor")}
                      </Text>
                      <Text variant="setting" class="text-foreground">{item().author}</Text>
                    </View>
                    <View class="flex-row flex-wrap items-center justify-between gap-2">
                      <Text variant="detail" class="text-muted-foreground">
                        {local() ? t("settings.plugins.installedSignature", { version: pluginVersionLabel(local()!) })
                          : t("settings.plugins.signatureLabel")}
                      </Text>
                      <If when={local()} else={
                        <Text variant="detail" class="text-muted-foreground">{t("settings.plugins.signaturePending")}</Text>
                      }>
                        {(manifest) => <PluginTrustBadge testID="plugin-detail-trust" manifest={manifest()} />}
                      </If>
                    </View>
                    <View class="flex-row items-center justify-between gap-2">
                      <Text variant="detail" class="text-muted-foreground">
                        {t("settings.plugins.detailCategory")}
                      </Text>
                      <Text variant="setting" class="text-foreground">
                        {categoryLabel(item().category)}
                      </Text>
                    </View>
                    <View class="flex-row items-center justify-between gap-2">
                      <Text variant="detail" class="text-muted-foreground">
                        {t("settings.plugins.detailRuntime")}
                      </Text>
                      <Text variant="setting" class="text-foreground">
                        {t("settings.plugins.runtimeSidecar")}
                      </Text>
                    </View>
                    <If when={pkgSize()}>
                      {(sz) => (
                        <View class="flex-row items-center justify-between gap-2">
                          <Text variant="detail" class="text-muted-foreground">
                            {t("settings.plugins.detailPackageSize")}
                          </Text>
                          <Text variant="detail" class="font-medium text-foreground tabular-nums">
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
                      <Text variant="setting" class="text-foreground">
                        {t("settings.plugins.detailPermissions")}
                      </Text>
                    </View>
                    <If
                      when={(item().permissions ?? []).length > 0}
                      else={
                        <Text variant="detail" class="text-muted-foreground">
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
                      <Text variant="setting" class="text-foreground">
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
