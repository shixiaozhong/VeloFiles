// Argus-inspired "What's New / Release Notes" modal dialog.
// Displays app icon, version heading, release date, categorized badge sections with 2-column
// feature cards (or native TextView Markdown fallback), GitHub release link, and Close action.
import { computed, effect, Image, platform, Scroll, View } from "nsh";
import { Dialog as BaseDialog, TextView } from "nsh/base";
import { OsShell } from "os-shell";
import appIcon from "../../assets/icon.png";
import { t } from "../i18n";
import {
  getBundledReleaseNotes,
  notesMatchLocale,
  parseReleaseNotesMarkdown,
  type ReleaseNoteItem,
  type ReleaseSectionTone,
} from "../releaseNotes";
import {
  activeUpdateLocale,
  applyUpdateNow,
  availableUpdate,
  closeReleaseNotesModal,
  downloadAvailableUpdate,
  githubReleaseUrlForVersion,
  refreshAvailableUpdateLocale,
  releaseNotesModal,
  updateStatus,
} from "../store";
import { Button, Text } from "../ui";

function sectionLabel(heading: string, tone: ReleaseSectionTone): string {
  const lower = heading.trim().toLowerCase();
  if (lower === "added") return t("releaseNotes.sectionAdded");
  if (lower === "fixed") return t("releaseNotes.sectionFixed");
  if (lower === "changed") return t("releaseNotes.sectionChanged");
  if (lower === "breaking" || lower === "breaking changes" || lower === "removed") {
    return t("releaseNotes.sectionBreaking");
  }
  if (tone === "breaking" && !heading) return t("releaseNotes.sectionBreaking");
  return heading;
}

const TONE_PILL_BG: Record<ReleaseSectionTone, string> = {
  breaking: "bg-destructive/12",
  added: "bg-success/12",
  changed: "bg-primary/12",
  fixed: "bg-warning/15",
  other: "bg-muted",
};

const TONE_DOT_BG: Record<ReleaseSectionTone, string> = {
  breaking: "bg-destructive",
  added: "bg-success",
  changed: "bg-primary",
  fixed: "bg-warning",
  other: "bg-muted-foreground",
};

const TONE_TEXT: Record<ReleaseSectionTone, string> = {
  breaking: "text-destructive",
  added: "text-success",
  changed: "text-primary",
  fixed: "text-warning",
  other: "text-foreground",
};

function chunkPairs(items: ReleaseNoteItem[]): [ReleaseNoteItem, ReleaseNoteItem | null][] {
  const rows: [ReleaseNoteItem, ReleaseNoteItem | null][] = [];
  for (let i = 0; i < items.length; i += 2) {
    rows.push([items[i], items[i + 1] ?? null]);
  }
  return rows;
}

export function ReleaseNotesModal() {
  const entry = () => releaseNotesModal();
  effect(() => {
    const info = entry();
    const _loc = activeUpdateLocale();
    if (info && info.source === "available" && _loc) {
      void refreshAvailableUpdateLocale();
    }
  });
  const resolvedNotes = computed(() => {
    const info = entry();
    if (!info) return "";
    const loc = activeUpdateLocale();
    if (info.source === "current") {
      return getBundledReleaseNotes(info.version, loc)?.notes ?? info.notes;
    }
    if (!notesMatchLocale(info.notes, loc)) {
      const bundled = getBundledReleaseNotes(info.version, loc)?.notes;
      if (bundled) return bundled;
    }
    return info.notes;
  });
  const parsed = computed(() => parseReleaseNotesMarkdown(resolvedNotes()));

  return (
    <BaseDialog
      open={Boolean(entry())}
      onOpenChange={(e) => {
        if (!e.open) closeReleaseNotesModal();
      }}
      accessibilityLabel={
        entry() ? t("releaseNotes.title", { version: entry()!.version }) : t("releaseNotes.fallbackTitle")
      }
      testID="release-notes-modal"
      animation="fade"
      backdropClass={platform.desktop ? "bg-black/30" : "bg-black/45"}
      class="m-auto w-[700px] max-w-[92%] overflow-hidden rounded-xl border border-border bg-popover shadow-2xl"
    >
      <If when={entry()}>
        {(info) => {
          const githubUrl = () => info().url || githubReleaseUrlForVersion(info().version);
          return (
            <View class="w-full">
              {/* Top Header */}
              <View class="flex-row items-center gap-3.5 px-6 pt-5 pb-4">
                <View class="size-11 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border/70 bg-card p-1.5">
                  <Image
                    src={appIcon}
                    accessibilityElementsHidden
                    class="size-full object-contain"
                  />
                </View>
                <View class="flex-1 min-w-0 gap-0.5">
                  <Text
                    role="header"
                    class="truncate text-lg font-semibold text-popover-foreground"
                  >
                    {t("releaseNotes.title", { version: info().version })}
                  </Text>
                  <If when={Boolean(info().date)}>
                    <Text class="text-xs text-muted-foreground">
                      {t("releaseNotes.releasedOn", { date: info().date ?? "" })}
                    </Text>
                  </If>
                </View>
                <If when={parsed().sections.length > 1}>
                  <View class="shrink-0 flex-row flex-wrap items-center justify-end gap-1.5">
                    <Each of={parsed().sections} key={(s) => `hdr:${s.tone}:${s.heading}`}>
                      {(sec) => (
                        <View
                          class={`flex-row items-center gap-1 rounded-full px-2 py-0.5 ${TONE_PILL_BG[sec().tone]}`}
                        >
                          <View class={`size-1.5 rounded-full ${TONE_DOT_BG[sec().tone]}`} />
                          <Text class={`text-[11px] font-medium ${TONE_TEXT[sec().tone]}`}>
                            {sectionLabel(sec().heading, sec().tone)}
                          </Text>
                          <Text
                            class={`text-[11px] opacity-80 tabular-nums ${TONE_TEXT[sec().tone]}`}
                          >
                            {sec().items.length}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
              </View>

              {/* Scrollable Release Notes Content */}
              <Scroll
                class="max-h-[520px] w-full"
                contentClass="gap-4 pl-6 pr-7 pb-5"
                scrollbar={{
                  mode: "always",
                  vertical: {
                    class: "w-3 p-0.5",
                    thumbClass:
                      "rounded-full bg-muted-foreground/35 hover:bg-muted-foreground/55",
                  },
                }}
              >
                <If
                  when={parsed().hasStructuredSections}
                  else={
                    <If
                      when={resolvedNotes().trim().length > 0}
                      else={
                        <Text class="text-sm text-muted-foreground">
                          {t("releaseNotes.empty")}
                        </Text>
                      }
                    >
                      <TextView
                        markdown={resolvedNotes()}
                        selectable
                        class="text-popover-foreground"
                      />
                    </If>
                  }
                >
                  <View class="gap-4">
                    <If when={parsed().introParagraphs.length > 0}>
                      <View class="gap-2.5">
                        <Each of={parsed().introParagraphs} key={(p) => p}>
                          {(para) => (
                            <Text class="text-sm leading-6 text-popover-foreground">
                              {para()}
                            </Text>
                          )}
                        </Each>
                      </View>
                    </If>

                    <Each of={parsed().sections} key={(s) => `${s.tone}:${s.heading}`}>
                      {(sec) => (
                        <View class="gap-2.5">
                          <View
                            class={`self-start flex-row items-center gap-1.5 rounded-full px-2.5 py-0.5 ${TONE_PILL_BG[sec().tone]}`}
                          >
                            <View
                              class={`size-1.5 rounded-full ${TONE_DOT_BG[sec().tone]}`}
                            />
                            <Text class={`text-xs font-semibold ${TONE_TEXT[sec().tone]}`}>
                              {sectionLabel(sec().heading, sec().tone)}
                            </Text>
                            <Text
                              class={`text-xs opacity-75 tabular-nums ${TONE_TEXT[sec().tone]}`}
                            >
                              {sec().items.length}
                            </Text>
                          </View>

                          <If
                            when={sec().tone === "breaking"}
                            else={
                              <View class="gap-2.5">
                                <Each
                                  of={chunkPairs(sec().items)}
                                  key={([a, b]) => `${a.title}:${a.body}:${b?.title ?? ""}`}
                                >
                                  {(pair) => (
                                    <View class="flex-row gap-2.5">
                                      <View class="flex-1 min-w-0 gap-1 rounded-xl border border-border/75 bg-card/80 p-3">
                                        <If when={pair()[0].title.length > 0}>
                                          <Text class="text-sm font-semibold text-foreground">
                                            {pair()[0].title}
                                          </Text>
                                        </If>
                                        <If when={pair()[0].body.length > 0}>
                                          <Text class="text-xs leading-5 text-muted-foreground">
                                            {pair()[0].body}
                                          </Text>
                                        </If>
                                      </View>
                                      <If when={pair()[1]}>
                                        {(second) => (
                                          <View class="flex-1 min-w-0 gap-1 rounded-xl border border-border/75 bg-card/80 p-3">
                                            <If when={second().title.length > 0}>
                                              <Text class="text-sm font-semibold text-foreground">
                                                {second().title}
                                              </Text>
                                            </If>
                                            <If when={second().body.length > 0}>
                                              <Text class="text-xs leading-5 text-muted-foreground">
                                                {second().body}
                                              </Text>
                                            </If>
                                          </View>
                                        )}
                                      </If>
                                    </View>
                                  )}
                                </Each>
                              </View>
                            }
                          >
                            <View class="gap-2">
                              <Each of={sec().items} key={(it) => `${it.title}:${it.body}`}>
                                {(item) => (
                                  <View class="flex-row items-start gap-2">
                                    <View class="mt-2 size-1.5 shrink-0 rounded-full bg-destructive" />
                                    <View class="flex-1 min-w-0 gap-0.5">
                                      <If when={item().title.length > 0}>
                                        <Text class="text-sm font-semibold text-foreground">
                                          {item().title}
                                        </Text>
                                      </If>
                                      <If when={item().body.length > 0}>
                                        <Text class="text-xs leading-5 text-muted-foreground">
                                          {item().body}
                                        </Text>
                                      </If>
                                    </View>
                                  </View>
                                )}
                              </Each>
                            </View>
                          </If>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
              </Scroll>

              {/* Footer */}
              <View class="flex-row items-center justify-between gap-3 border-t border-border bg-background/50 px-6 py-3.5">
                <Button
                  label={t("releaseNotes.viewOnGithub")}
                  icon="external-link"
                  variant="ghost"
                  size="sm"
                  testID="release-notes-github-btn"
                  onPress={() => OsShell.openExternal(githubUrl())}
                />
                <View class="flex-row items-center gap-2">
                  <If
                    when={
                      info().source === "available" &&
                      updateStatus() === "available" &&
                      Boolean(availableUpdate()?.canInstall)
                    }
                  >
                    <Button
                      label={t("settings.about.updateDownloadBtn")}
                      icon="download"
                      variant="outline"
                      size="sm"
                      onPress={() => {
                        closeReleaseNotesModal();
                        void downloadAvailableUpdate({ autoQueueOnQuit: true });
                      }}
                    />
                  </If>
                  <If
                    when={info().source === "available" && updateStatus() === "ready"}
                  >
                    <Button
                      label={t("settings.about.updateInstallNow")}
                      icon="refresh-cw"
                      variant="outline"
                      size="sm"
                      onPress={() => {
                        closeReleaseNotesModal();
                        void applyUpdateNow();
                      }}
                    />
                  </If>
                  <Button
                    label={t("common.close")}
                    variant="primary"
                    size="sm"
                    testID="release-notes-close-btn"
                    onPress={closeReleaseNotesModal}
                  />
                </View>
              </View>
            </View>
          );
        }}
      </If>
    </BaseDialog>
  );
}
