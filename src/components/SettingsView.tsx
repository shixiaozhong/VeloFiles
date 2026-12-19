// Full-page Arke-style Settings tab (`settings://`) with left category navigation and live search.
import type { ScrollRef } from "nsh";
import { cleanup, effect, linkedSignal, Scroll, signal, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { DiskTree } from "disk-tree";
import { t } from "../i18n";
import { activeTabId, chromeTranslucent, currentWindowId, smoothScrolling } from "../store";
import { Icon, IconButton, Input, MOTION_CLASSES, Text } from "../ui";
import {
  ABOUT_KEYWORDS,
  clearRequestedSettingsSection,
  DISK_TREE_KEYWORDS,
  getSettingsTabState,
  matchesFilter,
  patchSettingsTabState,
  PLUGINS_KEYWORDS,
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
  const cpuCount = DiskTree.cpuCount();
  let scrollRef: ScrollRef | undefined;
  let scrollY = initialSaved?.scrollY ?? 0;
  let scrollRestoreLockUntil = scrollY > 0 ? Date.now() + 140 : 0;
  let scrollTimer1: ReturnType<typeof setTimeout> | undefined;
  let scrollTimer2: ReturnType<typeof setTimeout> | undefined;

  const persistCurrentState = () => {
    patchSettingsTabState(initialKey, {
      section: activeSection(),
      query: filterQuery(),
      scrollY,
    });
  };

  cleanup(() => {
    if (scrollTimer1 !== undefined) clearTimeout(scrollTimer1);
    if (scrollTimer2 !== undefined) clearTimeout(scrollTimer2);
    clearRequestedSettingsSection();
  });

  effect(() => {
    persistCurrentState();
  });

  effect(() => {
    const req = requestedSettingsEntry();
    if (req) {
      scrollY = 0;
      scrollRef?.scrollTo({ y: 0, animated: false });
    }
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
    showCard("plugins", PLUGINS_KEYWORDS) ||
    showCard("about", ABOUT_KEYWORDS);

  return (
    <View
      testID="settings-view"
      class={
        chromeTranslucent()
          ? "flex-1 min-h-0 flex-row bg-transparent"
          : "flex-1 min-h-0 flex-row bg-card"
      }
    >
      {/* Left Settings Rail: Title + Live Search + Category Navigation */}
      <View
        testID="settings-nav-rail"
        class={
          chromeTranslucent()
            ? "w-56 shrink-0 border-r border-border/60 bg-transparent"
            : "w-56 shrink-0 border-r border-border bg-background/50"
        }
      >
        <View class="shrink-0 gap-3 px-3 pt-5 pb-3">
          <View class="flex-row items-center gap-2 px-1">
            <Icon name="settings" size={16} tone="primary" />
            <Text class="text-sm font-semibold text-foreground">{t("common.settings")}</Text>
          </View>

          <View
            class={
              chromeTranslucent()
                ? "h-8 w-full flex-row items-center gap-1.5 rounded-lg border border-input/75 bg-card/55 px-2.5 focus-within:border-ring"
                : "h-8 w-full flex-row items-center gap-1.5 rounded-lg border border-input bg-card px-2.5 focus-within:border-ring"
            }
          >
            <Icon name="search" size={13} tone="muted" />
            <Input
              value={filterQuery()}
              onChange={filterQuery.set}
              placeholder={t("settings.findSetting")}
              accessibilityLabel={t("settings.findSetting")}
              returnKeyType="search"
              testID="settings-search-input"
              class="h-6 flex-1 min-w-0 border-0 bg-transparent px-0 text-xs"
            />
            <If when={filterQuery().length > 0}>
              <IconButton
                icon="x"
                size="xs"
                accessibilityLabel={t("settings.clearSearch")}
                onPress={() => filterQuery.set("")}
                class="size-4 rounded-full"
              />
            </If>
          </View>
        </View>

        <Scroll
          smoothWheel={smoothScrolling()}
          class="flex-1 min-h-0"
          contentClass="gap-1 px-2.5 pb-3"
        >
          <Each of={SECTIONS} key={(s) => s.id}>
            {(sec) => {
              const selected = () => !isSearching() && activeSection() === sec().id;
              return (
                <BaseButton
                  selected={selected()}
                  testID={`settings-nav-${sec().id}`}
                  accessibilityLabel={t("settings.sectionA11y", { label: sec().label() })}
                  onPress={() => {
                    clearRequestedSettingsSection();
                    filterQuery.set("");
                    activeSection.set(sec().id);
                    if (sec().id === "plugins") {
                      pluginsResetSeq.update((n) => n + 1);
                    }
                    scrollY = 0;
                    scrollRef?.scrollTo({ y: 0, animated: false });
                    persistCurrentState();
                  }}
                  class={`h-8 flex-row items-center gap-2.5 rounded-lg px-3 focus-visible:outline-2 focus-visible:outline-ring ${
                    selected()
                      ? "bg-accent"
                      : "bg-transparent hover:bg-muted/70"
                  } ${MOTION_CLASSES.hoverWash}`}
                >
                  <Icon
                    name={sec().icon}
                    size={14}
                    tone={selected() ? "primary" : "muted"}
                  />
                  <Text
                    class={`flex-1 truncate text-[13px] ${
                      selected()
                        ? "font-semibold text-foreground"
                        : "font-medium text-muted-foreground"
                    }`}
                  >
                    {sec().label()}
                  </Text>
                </BaseButton>
              );
            }}
          </Each>
        </Scroll>
      </View>

      {/* Right Scrollable Settings Canvas (centered comfortable reading column) */}
      <Scroll
        testID="settings-scroll-canvas"
        smoothWheel={smoothScrolling()}
        ref={(r) => {
          scrollRef = r;
          const targetY = scrollY;
          if (targetY > 0) {
            scrollRestoreLockUntil = Date.now() + 140;
            r.scrollTo({ y: targetY, animated: false });
            if (scrollTimer1 !== undefined) clearTimeout(scrollTimer1);
            if (scrollTimer2 !== undefined) clearTimeout(scrollTimer2);
            scrollTimer1 = setTimeout(() => {
              scrollTimer1 = undefined;
              scrollRef?.scrollTo({ y: targetY, animated: false });
            }, 0);
            scrollTimer2 = setTimeout(() => {
              scrollTimer2 = undefined;
              scrollRef?.scrollTo({ y: targetY, animated: false });
            }, 50);
          }
        }}
        onScroll={(e) => {
          if (Date.now() < scrollRestoreLockUntil) return;
          scrollY = Math.max(0, Math.round(e.offset.y));
          persistCurrentState();
        }}
        class="flex-1 min-w-0"
        contentClass="w-full items-center px-8 py-6"
      >
        <View testID="settings-content-column" class="w-full max-w-[760px] gap-5">
          {/* Page Heading */}
          <View class="gap-1">
            <Text role="header" class="text-lg font-semibold text-foreground">
              {isSearching() ? t("settings.searchResults") : currentSectionMeta().label()}
            </Text>
            <Text class="text-xs text-muted-foreground">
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
          <SettingsPluginsSection
            showCard={showCard}
            tabKey={initialKey}
            resetSubpageSeq={pluginsResetSeq}
          />
          <SettingsAboutSection showCard={showCard} cpuCount={cpuCount} />

          {/* Empty Search State */}
          <If when={!anyVisibleCard()}>
            <View class="items-center justify-center gap-2 rounded-xl border border-border bg-background/40 py-12 px-4">
              <Icon name="search" size={20} tone="muted" />
              <Text class="text-sm font-medium text-foreground">{t("settings.noMatchingTitle")}</Text>
              <Text class="text-xs text-muted-foreground">
                {t("settings.noMatchingDesc")}
              </Text>
            </View>
          </If>
        </View>
      </Scroll>
    </View>
  );
}
