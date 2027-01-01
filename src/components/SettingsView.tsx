import { PluginViews } from "./ExtensionSlots";
import { SearchField } from "../ui/SearchField";
import { compactPress, focusRing, navigationStyle, panelStyle, rowFeedback } from "../ui/chrome";
// Full-page Arke-style Settings tab (`settings://`) with left category navigation and live search.
import type { ScrollRef } from "nsh";
import { cleanup, effect, linkedSignal, Scroll, signal, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { DiskTree } from "disk-tree";
import { t } from "../i18n";
import {
  activeTabId, chromeTranslucent, currentWindowId, installedPlugins, pluginsHydrated,
  prefsHydrated, refreshOfficialPluginCatalog, unreadPluginUpdateCount,
} from "../store";
import { Badge, Icon, Text } from "../ui";
import {
  ABOUT_KEYWORDS,
  clearRequestedSettingsSection,
  DISK_TREE_KEYWORDS,
  getSettingsTabState,
  matchesFilter,
  patchSettingsTabState,
  pluginKeywords,
  PREVIEW_KEYWORDS,
  requestedSettingsEntry,
  SECTIONS,
  SETTINGS_KEYWORDS,
  STARTUP_GROUP_KEYWORDS,
  TERMINAL_GROUP_KEYWORDS,
  type SettingsSectionId,
  type ShowCardFn,
} from "./settings/settingsShared";
import { SettingsAboutSection } from "./settings/SettingsAboutSection";
import { SettingsAppearanceSection } from "./settings/SettingsAppearanceSection";
import { SettingsFilesSection } from "./settings/SettingsFilesSection";
import { SettingsGeneralSection } from "./settings/SettingsGeneralSection";
import { SettingsPluginsSection } from "./settings/SettingsPluginsSection";
import { SettingsPreviewSection } from "./settings/SettingsPreviewSection";
import { SettingsShortcutsSection } from "./settings/SettingsShortcutsSection";
import { SettingsToolsSection } from "./settings/SettingsToolsSection";

export function SettingsView() {
  const initialKey = `${currentWindowId()}:${activeTabId()}`;
  const initialSaved = getSettingsTabState(initialKey);
  const activeSection = linkedSignal<SettingsSectionId>(
    () => requestedSettingsEntry()?.section ?? initialSaved?.section ?? "general",
  );
  const filterQuery = linkedSignal(() =>
    requestedSettingsEntry() ? "" : (initialSaved?.query ?? ""),
  );
  const pluginsResetSeq = signal(0);
  // Share the plugin page's in-flight request and automatic refresh interval.
  void Promise.all([prefsHydrated, pluginsHydrated]).then(() => {
    if (installedPlugins().length) void refreshOfficialPluginCatalog(true);
  });
  const cpuCount = DiskTree.cpuCount();
  let scrollRef: ScrollRef | undefined;
  let scrollY = requestedSettingsEntry() ? 0 : (initialSaved?.scrollY ?? 0);
  const initialOffset = signal(0);
  let pendingY = scrollY;
  let viewportHeight = 0;
  let contentHeight = 0;

  // Layout may arrive before the plugin list. Apply the saved offset once,
  // without feeding every subsequent scroll back into the native view.
  const restoreWhenReady = () => {
    if (!pendingY || !viewportHeight || contentHeight <= viewportHeight) return;
    const target = pendingY;
    pendingY = 0;
    initialOffset.set(target);
  };

  const resetScroll = () => {
    pendingY = 0;
    scrollY = 0;
    scrollRef?.scrollTo({ y: 0, animated: false });
  };

  const updateQuery = (query: string) => {
    resetScroll();
    filterQuery.set(query);
  };

  const persistCurrentState = () => {
    patchSettingsTabState(initialKey, {
      section: activeSection(),
      query: filterQuery(),
      scrollY,
    });
  };

  cleanup(clearRequestedSettingsSection);

  effect(() => {
    persistCurrentState();
  });

  effect(() => {
    if (requestedSettingsEntry()) resetScroll();
  });
  const isSearching = () => filterQuery().trim().length > 0;
  const currentSectionMeta = () =>
    SECTIONS.find((s) => s.id === activeSection()) ?? SECTIONS[0];

  const showCard: ShowCardFn = (section, keywords) => {
    if (isSearching()) return matchesFilter(filterQuery(), keywords);
    return activeSection() === section;
  };

  const anyVisibleCard = () =>
    showCard("general", STARTUP_GROUP_KEYWORDS) ||
    showCard("general", TERMINAL_GROUP_KEYWORDS) ||
    showCard("appearance", SETTINGS_KEYWORDS.language) ||
    showCard("appearance", SETTINGS_KEYWORDS.theme) ||
    showCard("appearance", SETTINGS_KEYWORDS.accent) ||
    showCard("appearance", SETTINGS_KEYWORDS.colorStyle) ||
    showCard("appearance", SETTINGS_KEYWORDS.backdrop) ||
    showCard("appearance", SETTINGS_KEYWORDS.typography) ||
    showCard("appearance", SETTINGS_KEYWORDS.icons) ||
    showCard("files", SETTINGS_KEYWORDS.folderView) ||
    showCard("files", SETTINGS_KEYWORDS.hidden) ||
    showCard("files", SETTINGS_KEYWORDS.fileTags) ||
    showCard("files", SETTINGS_KEYWORDS.taskLimit) ||
    showCard("files", SETTINGS_KEYWORDS.folderSizes) ||
    showCard("files", SETTINGS_KEYWORDS.quickAccess) ||
    showCard("files", SETTINGS_KEYWORDS.pinnedMenu) ||
    showCard("preview", PREVIEW_KEYWORDS) ||
    showCard("shortcuts", SETTINGS_KEYWORDS.shortcuts) ||
    showCard("launcher", SETTINGS_KEYWORDS.launcher) ||
    showCard("disktree", DISK_TREE_KEYWORDS) ||
    showCard("plugins", pluginKeywords()) ||
    showCard("about", ABOUT_KEYWORDS);

  return (
    <View
      testID="settings-view"
      class={
        chromeTranslucent()
          ? "flex-1 min-h-0 flex-row bg-transparent"
          : "flex-1 min-h-0 flex-row bg-background"
      }
    >
      {/* Left Settings Rail: Title + Live Search + Category Navigation */}
      <View
        testID="settings-nav-rail"
        class="w-56 shrink-0"
      >
        <View class="shrink-0 gap-3 px-3 pt-5 pb-3">
          <View class="flex-row items-center gap-2 px-1">
            <Icon name="settings" size={16} tone="primary" />
            <Text variant="section" class="text-foreground">{t("common.settings")}</Text>
          </View>

          <SearchField
            testID="settings-search-input"
            value={filterQuery()}
            onChange={updateQuery}
            onClear={() => updateQuery("")}
            placeholder={t("settings.findSetting")}
            clearLabel={t("settings.clearSearch")}
          />
        </View>

        <Scroll
          class="flex-1 min-h-0"
          contentClass="gap-1 px-2.5 pb-3"
        >
          <Each of={SECTIONS} key={(s) => s.id}>
            {(sec) => {
              const selected = () => !isSearching() && activeSection() === sec().id;
              const unread = () => sec().id === "plugins" ? unreadPluginUpdateCount() : 0;
              return (
                <BaseButton
                  selected={selected()}
                  testID={`settings-nav-${sec().id}`}
                  accessibilityLabel={unread()
                    ? t("settings.plugins.unreadUpdatesA11y", { count: unread() })
                    : t("settings.sectionA11y", { label: sec().label() })}
                  onPress={() => {
                    clearRequestedSettingsSection();
                    filterQuery.set("");
                    activeSection.set(sec().id);
                    if (sec().id === "plugins") {
                      pluginsResetSeq.update((n) => n + 1);
                    }
                    resetScroll();
                    persistCurrentState();
                  }}
                  style={navigationStyle()}
                  activeStyle={compactPress().activeStyle}
                  focusVisibleStyle={focusRing()}
                  class={`h-8 flex-row items-center gap-2.5 px-3 ${rowFeedback(selected())}`}
                >
                  <Icon
                    name={sec().icon}
                    size={14}
                    tone={selected() ? "primary" : "muted"}
                  />
                  <Text
                    variant="control" class={`flex-1 truncate ${
                      selected()
                        ? "font-semibold text-foreground"
                        : "font-medium text-muted-foreground"
                    }`}
                  >
                    {sec().label()}
                  </Text>
                  <If when={unread() > 0}>
                    <View testID="settings-plugin-updates-badge" class="shrink-0" accessibilityElementsHidden>
                      <Badge tone="primary" label={String(unread())} />
                    </View>
                  </If>
                </BaseButton>
              );
            }}
          </Each>
        </Scroll>
      </View>

      <View class="my-3 shrink-0 border-r border-border/60" />

      {/* Right Scrollable Settings Canvas (centered comfortable reading column) */}
      <Scroll
        testID="settings-scroll-canvas"
        ref={(r) => { scrollRef = r; }}
        contentOffset={{ y: initialOffset() }}
        onLayout={({ bounds }) => {
          viewportHeight = bounds.size.height;
          restoreWhenReady();
        }}
        onScroll={(e) => {
          if (pendingY && e.offset.y === 0) return;
          pendingY = 0;
          scrollY = Math.max(0, Math.round(e.offset.y));
          persistCurrentState();
        }}
        class="flex-1 min-w-0"
        contentClass="w-full items-center px-8"
      >
        <View
          testID="settings-content-column"
          class="w-full max-w-[760px] gap-5 py-6"
          onLayout={({ bounds }) => {
            contentHeight = bounds.size.height;
            restoreWhenReady();
          }}
        >
          {/* Page Heading */}
          <View class="gap-1">
            <Text role="header" variant="page" class="text-foreground">
              {isSearching() ? t("settings.searchResults") : currentSectionMeta().label()}
            </Text>
            <Text variant="detail" class="text-muted-foreground">
              {isSearching()
                ? t("settings.showingMatching", { query: filterQuery().trim() })
                : currentSectionMeta().description()}
            </Text>
          </View>

          <SettingsGeneralSection showCard={showCard} />
          <SettingsAppearanceSection showCard={showCard} />
          <SettingsFilesSection showCard={showCard} />
          <SettingsPreviewSection showCard={showCard} />
          <SettingsShortcutsSection showCard={showCard} />
          <SettingsToolsSection showCard={showCard} cpuCount={cpuCount} />
          <If when={showCard("plugins", pluginKeywords())}><PluginViews slot="settings.sections" /></If>
          <SettingsPluginsSection
            showCard={showCard}
            tabKey={initialKey}
            resetSubpageSeq={pluginsResetSeq}
            sectionActive={!isSearching() && activeSection() === "plugins"}
          />
          <SettingsAboutSection showCard={showCard} cpuCount={cpuCount} />

          {/* Empty Search State */}
          <If when={!anyVisibleCard()}>
            <View style={panelStyle("card")} class="items-center justify-center gap-2 border py-12 px-4">
              <Icon name="search" size={20} tone="muted" />
              <Text variant="section" class="text-foreground">{t("settings.noMatchingTitle")}</Text>
              <Text variant="detail" class="text-muted-foreground">
                {t("settings.noMatchingDesc")}
              </Text>
            </View>
          </If>
        </View>
      </Scroll>
    </View>
  );
}
