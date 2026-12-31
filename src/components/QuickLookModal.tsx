import { rendererFor } from "../store/plugins/extensions/kernel";
import { previewFor } from "../store/plugins/extensions/registry";
import { activeTheme, colors } from "shadcn-nsh/theme";
import { modalCorners, panelStyle, previewStyle } from "../ui/chrome";
import { cleanup, colorScheme, computed, effect, Image, linkedSignal, reduceMotion, Scroll, signal, View } from "nsh";
import { Dialog as BaseDialog, TextView } from "nsh/base";
import type { FileEntry } from "explorer-fs";
import { FilePreview, type FilePreviewResult } from "file-preview";
import { is3mfPath } from "../archivePath";
import {
  formatBytes,
  formatDate,
  isPreviewableImage,
  isSvgEntry,
  kindLabel,
} from "../format";
import { createImageTransition, imageTransition, thumbnailKey } from "./preview/imageTransition";
import { createRasterSource, imageRevision } from "./preview/rasterSource";
import { t } from "../i18n";
import {
  activePane,
  currentWindowId,
  classifyArchivePasswordError,
  closeQuickLook,
  findRecommendedPluginForExt,
  inspectFileWithPlugins,
  installedPlugins,
  installOfficialPlugin,
  PluginReviewCancelled,
  isInstallingPlugin,
  localizedPluginText,
  openArchiveInExplorer,
  openEntry,
  openSettings,
  parseArchiveViewPath,
  prewarmPluginPreviews,
  previewCodeWrap,
  previewMarkdownMode,
  previewTextMaxKb,
  quickLookEntry,
  setPluginEnabled,
  setPreviewCodeWrap,
  setPreviewMarkdownMode,
  showNotice,
  stepQuickLook,
  unlockArchiveAndRefresh,
  visibleEntries,
  type RecommendedPluginMatch,
} from "../store";
import { Badge, Button, Icon, IconButton, Text } from "../ui";
import { FileEntryIcon, prewarmSystemIconPaths } from "./FileEntryIcon";
import { CodePreviewBody } from "./preview/CodePreview";
import { TablePreviewBody } from "./preview/TablePreview";
import { PdfPreviewBody } from "./preview/PdfPreview";
import { AudioPreviewBody, VideoPreviewBody } from "./preview/MediaPreview";
import { requestSettingsSection } from "./settings/settingsShared";

interface QuickLookSnapshot {
  entry: FileEntry;
  data: FilePreviewResult;
  source: "archive" | "builtin" | "plugin";
}

function recommendedPluginDisplayName(rec: RecommendedPluginMatch): string {
  const plugin = rec.kind === "official" ? rec.item : rec.plugin.manifest;
  const name = localizedPluginText(plugin.name, plugin.nameZh);
  return plugin.beta === true ? `${name} (Beta)` : name;
}

function isRecommendedPluginBusy(rec: RecommendedPluginMatch): boolean {
  return rec.kind === "official" ? isInstallingPlugin(rec.item.id) : false;
}

export function QuickLookModal() {
  const imageDims = signal<Record<string, { width: number; height: number }>>({});
  const imageFailed = signal<Record<string, boolean>>({});
  const svgToneOverride = signal<"light" | "dark" | null>(null);
  const svgCanvasTone = () => svgToneOverride() ?? colorScheme();

  // A Quick Look target is a snapshot. Follow its listing revision while it stays open.
  const listedTarget = computed(() => {
    const target = quickLookEntry();
    if (!target || !isPreviewableImage(target) || parseArchiveViewPath(target.path)) return target;
    return visibleEntries().find((e) => e.path === target.path) ?? target;
  });
  const liveTarget = computed((prev: FileEntry | null | undefined) => {
    const latest = listedTarget();
    if (!latest || !isPreviewableImage(latest) || parseArchiveViewPath(latest.path)) return latest;
    return prev && imageRevision(prev) === imageRevision(latest) ? prev : latest;
  });
  const previewRes = computed(async (): Promise<QuickLookSnapshot | null> => {
    const target = liveTarget();
    if (!target) return null;
    // Re-evaluate when a provider or its decoding preferences change.
    void installedPlugins();
    rendererFor(target)?.revision();
    const limitBytes = previewTextMaxKb() * 1024;
    return { entry: target, ...await inspectFileWithPlugins(target, limitBytes) };
  });

  // Windows can keep playing a detached <Video>. Clear its source while it is
  // still mounted, then allow the next frame to remove it or switch files.
  const videoReleased = linkedSignal(() => {
    void quickLookEntry()?.path;
    return false;
  });
  // Atomically commit new entry + preview payload together so header metadata and body swap in one frame.
  const committed = computed<QuickLookSnapshot | null>((prev: QuickLookSnapshot | null | undefined) => {
    const target = quickLookEntry();
    if (prev?.data.mode === "video" && prev.entry.path !== target?.path && !videoReleased()) return prev;
    if (!target || previewRes.state() === "errored") return null;
    const snap = previewRes();
    if (snap && snap.entry.path === target.path) {
      return snap;
    }
    return prev ?? null;
  });

  const releasingVideo = computed(() => {
    const snap = committed();
    return snap?.data.mode === "video" && snap.entry.path !== quickLookEntry()?.path;
  });
  effect(() => {
    if (!releasingVideo() || videoReleased()) return;
    const frame = requestAnimationFrame(() => videoReleased.set(true));
    return () => cancelAnimationFrame(frame);
  });

  const svgViewMode = linkedSignal<"rendered" | "source">(() => {
    void committed()?.entry.path;
    return "rendered";
  });

  const pixelatedOverride = linkedSignal<boolean | null>(() => {
    void committed()?.entry.path;
    return null;
  });

  const showPixelatedButton = computed(() => {
    if (committed()?.data.mode !== "image") return false;
    const current = committed()?.entry;
    if (!current) return false;
    if (current.extension.toLowerCase() === "ico") return true;
    const dims = imageDims()[imageRevision(current)];
    return Boolean(dims && Math.max(dims.width, dims.height) <= 512);
  });

  const isPixelatedImage = computed(() => {
    if (!showPixelatedButton()) return false;
    const override = pixelatedOverride();
    if (override !== null) return override;
    const current = committed()?.entry;
    if (!current) return false;
    if (current.extension.toLowerCase() === "ico") return true;
    const dims = imageDims()[imageRevision(current)];
    return Boolean(dims && Math.max(dims.width, dims.height) <= 128);
  });

  const isVisualPreview = computed(() => {
    const mode = committed()?.data.mode;
    return mode === "image" || mode === "svg";
  });

  const loadedImageUrl = linkedSignal(() => {
    void isVisualPreview();
    return "";
  });

  const showSlowLoading = linkedSignal(() => {
    void quickLookEntry()?.path;
    void previewRes.state();
    void committed()?.entry.path;
    return false;
  });

  let slowTimer: ReturnType<typeof setTimeout> | undefined;
  const clearSlowTimer = () => {
    if (slowTimer !== undefined) {
      clearTimeout(slowTimer);
      slowTimer = undefined;
    }
  };
  cleanup(clearSlowTimer);

  effect(() => {
    const target = quickLookEntry();
    clearSlowTimer();
    if (!target) return;
    if (committed()?.entry.path === target.path) return;
    if (previewRes.state() === "pending") {
      // Delay the loading placeholder briefly even on initial open so fast local previews
      // (videos, images, text) never flash "Loading…" for a single frame before mounting.
      slowTimer = setTimeout(() => {
        if (previewRes.state() === "pending" && quickLookEntry()?.path === target.path) {
          showSlowLoading.set(true);
        }
      }, 150);
    }
  });

  // Pre-warm adjacent entries' SVG raster cache and native OS icons so arrow-stepping feels instant.
  effect(() => {
    const current = quickLookEntry();
    if (!current) return;
    const list = visibleEntries();
    if (list.length <= 1) return;
    const idx = list.findIndex((e) => e.path === current.path);
    if (idx === -1) return;
    const neighbors: FileEntry[] = [];
    for (const delta of [1, -1]) {
      const candidate = list[((idx + delta) % list.length + list.length) % list.length];
      if (candidate && candidate.path !== current.path) {
        neighbors.push(candidate);
      }
    }
    if (neighbors.length === 0) return;
    const localNeighbors = neighbors.filter((n) => !parseArchiveViewPath(n.path));
    prewarmSystemIconPaths(localNeighbors, 16);
    prewarmSystemIconPaths(localNeighbors, 48);
    for (const n of neighbors) {
      if (isSvgEntry(n) && !parseArchiveViewPath(n.path)) {
        void FilePreview.renderSvg(n.path, 1600).catch(() => {});
      }
    }
  });

  let previousIndex = -1;
  let direction = 1;
  effect(() => {
    const current = quickLookEntry();
    if (!current) {
      previousIndex = -1;
      direction = 1;
      return;
    }
    const snap = committed();
    if (snap?.source !== "plugin" || snap.entry.path !== current.path || snap.data.mode !== "image") return;
    const list = visibleEntries();
    const idx = list.findIndex((e) => e.path === current.path);
    if (idx < 0 || list.length < 2) return;
    if (previousIndex >= 0 && previousIndex !== idx) {
      const distance = (idx - previousIndex + list.length) % list.length;
      direction = distance <= list.length / 2 ? 1 : -1;
    }
    previousIndex = idx;

    const seen = new Set([current.path]);
    const neighbors: FileEntry[] = [];
    for (const delta of [direction, 2 * direction, -direction]) {
      const entry = list[(idx + delta + list.length) % list.length];
      if (entry && !entry.isDir && !seen.has(entry.path) && !parseArchiveViewPath(entry.path)) {
        seen.add(entry.path);
        neighbors.push(entry);
      }
    }
    if (!neighbors.length) return;
    const limit = previewTextMaxKb() * 1024;
    let cancel: (() => void) | undefined;
    const timer = setTimeout(() => {
      cancel = prewarmPluginPreviews(current, neighbors, limit);
    }, 50);
    return () => {
      clearTimeout(timer);
      cancel?.();
    };
  });

  const isPasswordBlocked = () => {
    const target = quickLookEntry();
    return Boolean(
      target &&
        classifyArchivePasswordError(previewRes.error()) &&
        parseArchiveViewPath(target.path),
    );
  };

  const isOpen = computed(() => quickLookEntry() !== null || releasingVideo());
  const previewFailure = computed(() => {
    if (previewRes.state() !== "errored") return null;
    const error = previewRes.error();
    return error instanceof Error ? error.message : String(error ?? "");
  });

  let lastKnownEntry: FileEntry | null = null;
  const displayEntry = (): FileEntry | null => {
    const target = quickLookEntry();
    if (!target) return null;
    const resolved = isPasswordBlocked() || showSlowLoading() ? target : (committed()?.entry ?? target);
    lastKnownEntry = resolved;
    return resolved;
  };

  const entry = (): FileEntry => displayEntry() ?? lastKnownEntry!;

  const activeData = (): FilePreviewResult | undefined => {
    if (isPasswordBlocked() || showSlowLoading()) return undefined;
    return committed()?.data;
  };

  // Archive and plugin-generated URLs already identify their own output.
  const localRaster = computed(() => {
    const snap = committed();
    if (
      snap?.source !== "builtin" ||
      snap.data.mode !== "image" ||
      !isPreviewableImage(snap.entry) ||
      isSvgEntry(snap.entry)
    ) return null;
    return snap.entry;
  });
  const rasterSource = createRasterSource(() => {
    const raster = localRaster();
    const latest = listedTarget();
    return raster && latest && imageRevision(raster) === imageRevision(latest) ? latest : raster;
  });
  const imageUrl = () => (localRaster() ? rasterSource.url() : activeData()?.fileUrl);

  const windowId = currentWindowId();
  const transition = createImageTransition(
    isOpen,
    () => {
      const snap = committed();
      const image = snap?.source === "plugin" && snap.data.mode === "image" ? snap.entry : localRaster();
      if (!image) return "";
      const revision = imageRevision(image);
      return imageFailed()[revision] ? "" : thumbnailKey(windowId, activePane(), revision);
    },
    imageUrl,
  );

  const showMarkdownSource = () =>
    activeData()?.mode === "markdown" && previewMarkdownMode() === "source";

  const showSvgRendered = () => {
    const data = activeData();
    const entry = displayEntry();
    return Boolean(
      data &&
        entry &&
        data.mode === "svg" &&
        svgViewMode() === "rendered" &&
        data.fileUrl.length > 0 &&
        !imageFailed()[imageRevision(entry)],
    );
  };

  const showSvgSource = () => {
    const data = activeData();
    const entry = displayEntry();
    return Boolean(
      data &&
        entry &&
        data.mode === "svg" &&
        (svgViewMode() === "source" || imageFailed()[imageRevision(entry)] || !data.fileUrl),
    );
  };

  const canStep = () => visibleEntries().length > 1;

  return (
    <BaseDialog
      open={isOpen() || !!transition.origin()}
      closeOnEscape={false}
      closeOnBackdropPress={false}
      onCancel={closeQuickLook}
      onOpenChange={(e) => {
        if (!e.open) closeQuickLook();
      }}
      accessibilityLabel={t("common.quickLook")}
      animation={reduceMotion() || transition.origin() ? "none" : "fade"}
      backdropStyle={{ backgroundColor: colors.scrim }}
      class="relative m-auto w-[860px] max-w-[92%] h-[620px] max-h-[88%]"
    >
      <If when={isOpen()}>
        <View
          testID="quick-look-modal"
          ref={transition.setPanel}
          style={panelStyle("modal")}
          focusable
          class={`flex-1 min-h-0 border bg-popover focus-visible:outline-none ${transition.origin() ? "" : "overflow-hidden"}`}
        >
            {/* Header Bar */}
            <View style={modalCorners("top")} class="h-12 flex-row items-center justify-between gap-3 border-b border-border bg-card px-4">
              <View class="flex-1 min-w-0 flex-row items-center gap-2 overflow-hidden">
                <View class="shrink-0">
                  <FileEntryIcon entry={entry()} size={16} />
                </View>
                <Text variant="section" class="min-w-0 flex-1 truncate text-foreground">
                  {entry().name}
                </Text>
                <View class="shrink-0 flex-row items-center gap-2">
                  <Badge label={kindLabel(entry())} />
                  <If when={!entry().isDir}>
                    <Text variant="detail" class="text-muted-foreground tabular-nums">
                      {formatBytes(entry().size)}
                    </Text>
                  </If>
                  <If when={activeData()?.mode === "directory"}>
                    <Text variant="detail" class="text-muted-foreground tabular-nums">
                      {t("statusBar.countMany", { count: activeData()?.childCount ?? 0 })}
                    </Text>
                  </If>
                  <If when={activeData()?.mode === "pdf" && (activeData()?.pdfPageCount ?? 1) === 1}>
                    <Text variant="detail" class="text-muted-foreground tabular-nums">
                      {t("quickLook.onePage")}
                    </Text>
                  </If>
                  <If
                    when={
                      (activeData()?.lineCount ?? 0) > 0 &&
                      activeData()?.mode !== "table" &&
                      !showSvgRendered()
                    }
                  >
                    <Text variant="detail" class="text-muted-foreground tabular-nums">
                      {t("quickLook.lines", { count: activeData()?.lineCount ?? 0 })}
                    </Text>
                  </If>
                  <If
                    when={
                      activeData()?.mode === "svg" &&
                      (activeData()?.svgWidth ?? 0) > 0 &&
                      (activeData()?.svgHeight ?? 0) > 0
                    }
                    else={
                      <If when={imageDims()[imageRevision(entry())]}>
                        {(dims) => (
                          <Text variant="detail" class="text-muted-foreground tabular-nums">
                            {dims().width} × {dims().height} px
                          </Text>
                        )}
                      </If>
                    }
                  >
                    <Text variant="detail" class="text-muted-foreground tabular-nums">
                      {activeData()?.svgWidth} × {activeData()?.svgHeight} px
                    </Text>
                  </If>
                </View>
              </View>

              <View class="shrink-0 flex-row items-center gap-1">
                {/* File-type-specific actions stay to the left so prev/next buttons never shift horizontally */}
                <If when={showPixelatedButton()}>
                  <Button
                    testID="quick-look-pixelated-btn"
                    label={t("quickLook.pixelated")}
                    variant="outline"
                    size="xs"
                    selected={isPixelatedImage()}
                    onPress={() => pixelatedOverride.set(!isPixelatedImage())}
                  />
                </If>
                <If when={activeData()?.mode === "svg"}>
                  <If when={showSvgRendered()}>
                    <IconButton
                      testID="quick-look-svg-bg-btn"
                      icon={svgCanvasTone() === "light" ? "moon" : "sun"}
                      size="sm"
                      accessibilityLabel={
                        svgCanvasTone() === "light"
                          ? t("quickLook.svgDarkCanvas")
                          : t("quickLook.svgLightCanvas")
                      }
                      tooltip={
                        svgCanvasTone() === "light"
                          ? t("quickLook.svgDarkCanvas")
                          : t("quickLook.svgLightCanvas")
                      }
                      onPress={() =>
                        svgToneOverride.set(svgCanvasTone() === "light" ? "dark" : "light")
                      }
                    />
                  </If>
                  <If when={(activeData()?.content.length ?? 0) > 0}>
                    <Button
                      testID="quick-look-svg-mode-btn"
                      label={
                        svgViewMode() === "source"
                          ? t("quickLook.svgRendered")
                          : t("quickLook.svgSource")
                      }
                      variant="outline"
                      size="xs"
                      selected={svgViewMode() === "source"}
                      onPress={() =>
                        svgViewMode.set(svgViewMode() === "source" ? "rendered" : "source")
                      }
                    />
                  </If>
                </If>
                <If when={activeData()?.mode === "markdown"}>
                  <Button
                    testID="quick-look-md-mode-btn"
                    label={
                      previewMarkdownMode() === "source"
                        ? t("quickLook.markdownRendered")
                        : t("quickLook.markdownSource")
                    }
                    variant="outline"
                    size="xs"
                    selected={previewMarkdownMode() === "source"}
                    onPress={() =>
                      setPreviewMarkdownMode(
                        previewMarkdownMode() === "source" ? "rendered" : "source",
                      )
                    }
                  />
                </If>
                <If
                  when={
                    activeData()?.mode === "code" ||
                    activeData()?.mode === "text" ||
                    showMarkdownSource() ||
                    showSvgSource()
                  }
                >
                  <Button
                    label={t("quickLook.wrap")}
                    variant="outline"
                    size="xs"
                    selected={previewCodeWrap()}
                    onPress={() => setPreviewCodeWrap(!previewCodeWrap())}
                  />
                </If>
                <If when={!entry().isDir && is3mfPath(entry().path) && !parseArchiveViewPath(entry().path)}>
                  <Button
                    testID="quick-look-browse-3mf-btn"
                    label={t("detailsPane.browse")}
                    icon="folder-open"
                    variant="outline"
                    size="sm"
                    onPress={() => {
                      const target = quickLookEntry() ?? entry();
                      closeQuickLook();
                      openArchiveInExplorer(target.path);
                    }}
                  />
                </If>
                <If when={canStep()}>
                  <IconButton
                    testID="quick-look-prev-btn"
                    icon="arrow-left"
                    size="sm"
                    accessibilityLabel={t("quickLook.prevItem")}
                    tooltip={t("quickLook.prevItem")}
                    shortcut="Left"
                    onPress={() => stepQuickLook(-1)}
                  />
                  <IconButton
                    testID="quick-look-next-btn"
                    icon="arrow-right"
                    size="sm"
                    accessibilityLabel={t("quickLook.nextItem")}
                    tooltip={t("quickLook.nextItem")}
                    shortcut="Right"
                    onPress={() => stepQuickLook(1)}
                  />
                </If>
                <Button
                  label={t("common.open")}
                  icon={entry().isDir ? "folder" : "external-link"}
                  variant="outline"
                  size="sm"
                  onPress={() => {
                    const target = quickLookEntry() ?? entry();
                    closeQuickLook();
                    openEntry(target);
                  }}
                />
                <IconButton
                  icon="x"
                  size="sm"
                  accessibilityLabel={t("quickLook.closeQuickLook")}
                  tooltip={t("common.close")}
                  shortcut="Esc"
                  onPress={closeQuickLook}
                />
              </View>
            </View>

            {/* Preview Body */}
            <View style={modalCorners("bottom")} class="flex-1 min-h-0 bg-background">
              <If when={previewFor(entry().extension ?? "")} else={
              <If
                when={isPasswordBlocked()}
                else={
                  <If
                    when={showSlowLoading() || !activeData() || (localRaster() && imageUrl() === undefined)}
                    else={
                      <If
                        when={
                          (activeData()?.mode === "image" && imageUrl() && !imageFailed()[imageRevision(entry())]) ||
                          showSvgRendered()
                        }
                        else={
                          <If
                            when={activeData()?.mode === "video"}
                            else={
                              <If
                                when={activeData()?.mode === "audio"}
                                else={
                                  <If
                                    when={activeData()?.mode === "pdf"}
                                    else={
                                      <If
                                        when={rendererFor(entry())?.supports(activeData())}
                                        else={
                                          <If
                                            when={
                                              activeData()?.mode === "table" &&
                                              activeData()?.table !== null
                                            }
                                            else={
                                              <If
                                                when={
                                                  activeData()?.mode === "markdown" ||
                                                  activeData()?.mode === "code" ||
                                                  activeData()?.mode === "text" ||
                                                  showSvgSource()
                                                }
                                                else={
                                                  <If
                                                    when={
                                                      activeData()?.mode === "keyValue" &&
                                                      activeData()?.kvItems !== null
                                                    }
                                                    else={
                                                      /* Folder / Binary summary card (+ optional plugin install CTA) */
                                                      <View class="flex-1 items-center justify-center gap-4 p-8">
                                                        <View style={previewStyle()} class="size-24 items-center justify-center bg-card border border-border">
                                                          <FileEntryIcon entry={entry()} size={48} />
                                                        </View>
                                                        <View class="items-center gap-1">
                                                          <Text variant="page" class="text-foreground">
                                                            {entry().name}
                                                          </Text>
                                                          <Text variant="detail" class="text-muted-foreground">
                                                            {kindLabel(entry())}
                                                            {entry().isDir
                                                              ? ` • ${t("statusBar.countMany", { count: activeData()?.childCount ?? 0 })}`
                                                              : ` • ${formatBytes(entry().size)}`}
                                                            {` • ${t("quickLook.modified", { date: formatDate(entry().modifiedMs) })}`}
                                                          </Text>
                                                          <Text variant="detail" class="select-text pt-1 font-mono text-muted-foreground">
                                                            {entry().path}
                                                          </Text>
                                                        </View>

                                                        <If
                                                          when={
                                                            !entry().isDir
                                                              ? findRecommendedPluginForExt(entry().extension)
                                                              : null
                                                          }
                                                        >
                                                          {(rec) => (
                                                            <View
                                                              testID="quick-look-plugin-recommendation"
                                                              style={panelStyle("card")}
                                                              class="mt-2 max-w-[440px] items-center gap-2.5 border bg-card px-5 py-3.5"
                                                            >
                                                              <If
                                                                when={rec().kind === "official"}
                                                                else={
                                                                  <>
                                                                    <Text variant="detail" class="text-center text-muted-foreground">
                                                                      {t("settings.plugins.recommendEnableHint", {
                                                                        name: recommendedPluginDisplayName(
                                                                          rec(),
                                                                        ),
                                                                      })}
                                                                    </Text>
                                                                    <Button
                                                                      testID="quick-look-enable-plugin-btn"
                                                                      label={t("settings.plugins.enablePluginBtn")}
                                                                      icon="puzzle"
                                                                      variant="primary"
                                                                      size="sm"
                                                                      onPress={() => {
                                                                        const r = rec();
                                                                        if (r.kind === "disabled") {
                                                                          setPluginEnabled(r.plugin.id, true);
                                                                        }
                                                                      }}
                                                                    />
                                                                  </>
                                                                }
                                                              >
                                                                <Text variant="detail" class="text-center text-muted-foreground">
                                                                  {t("settings.plugins.recommendInstallHint", {
                                                                    name: recommendedPluginDisplayName(
                                                                      rec(),
                                                                    ),
                                                                  })}
                                                                </Text>
                                                                <View class="flex-row items-center gap-2">
                                                                  <Button
                                                                    testID="quick-look-install-plugin-btn"
                                                                    label={
                                                                      isRecommendedPluginBusy(rec())
                                                                        ? t("settings.plugins.installing")
                                                                        : t("settings.plugins.installOfficialCta")
                                                                    }
                                                                    icon="download"
                                                                    variant="primary"
                                                                    size="sm"
                                                                    busy={isRecommendedPluginBusy(rec())}
                                                                    onPress={() => {
                                                                      const r = rec();
                                                                      if (r.kind === "official") {
                                                                        void installOfficialPlugin(r.item).catch(
                                                                          (err) => {
                                                                            if (err instanceof PluginReviewCancelled) return;
                                                                            showNotice(
                                                                              err instanceof Error
                                                                                ? err.message
                                                                                : String(err),
                                                                              true,
                                                                            );
                                                                          },
                                                                        );
                                                                      }
                                                                    }}
                                                                  />
                                                                  <Button
                                                                    testID="quick-look-manage-plugins-btn"
                                                                    label={t("settings.plugins.openManagerBtn")}
                                                                    variant="outline"
                                                                    size="sm"
                                                                    onPress={() => {
                                                                      closeQuickLook();
                                                                      requestSettingsSection("plugins");
                                                                      openSettings();
                                                                    }}
                                                                  />
                                                                </View>
                                                              </If>
                                                            </View>
                                                          )}
                                                        </If>
                                                      </View>
                                                    }
                                                  >
                                                    <Scroll
                                                      class="flex-1"
                                                      contentClass="p-5 gap-3"
                                                    >
                                                      <If when={activeData()?.kvTitle}>
                                                        {(heading) => (
                                                          <Text variant="section" class="text-foreground">
                                                            {heading()}
                                                          </Text>
                                                        )}
                                                      </If>
                                                      <View
                                                        testID="quick-look-kv-table"
                                                        style={panelStyle("card")}
                                                        class="overflow-hidden border bg-card"
                                                      >
                                                        <Each
                                                          of={activeData()?.kvItems ?? []}
                                                          key={(row, idx) => `${idx}:${row.label}`}
                                                        >
                                                          {(row) => (
                                                            <View class="flex-row items-start justify-between gap-4 border-b border-border/60 px-4 py-2.5">
                                                              <Text variant="detail" class="w-40 shrink-0 font-medium text-muted-foreground">
                                                                {row().label}
                                                              </Text>
                                                              <Text class="flex-1 select-text font-mono text-foreground">
                                                                {row().value}
                                                              </Text>
                                                            </View>
                                                          )}
                                                        </Each>
                                                      </View>
                                                    </Scroll>
                                                  </If>
                                                }
                                              >
                                                {/* Markdown or Syntax-Highlighted Code / Text with Line Numbers */}
                                                <If
                                                  when={
                                                    activeData()?.mode === "markdown" &&
                                                    previewMarkdownMode() === "rendered"
                                                  }
                                                  else={
                                                    <View class="flex-1 min-h-0">
                                                      <If when={activeData()?.truncated}>
                                                        <View class="h-7 flex-row items-center border-b border-border bg-card px-4">
                                                          <Text variant="detail" class="text-muted-foreground">
                                                            {t("quickLook.truncatedNotice", {
                                                              limit: formatBytes(previewTextMaxKb() * 1024),
                                                              size: formatBytes(entry().size),
                                                            })}
                                                          </Text>
                                                        </View>
                                                      </If>
                                                      <Each of={[imageRevision(entry())]} key={(key) => key}>
                                                        {(revision) => (
                                                          <CodePreviewBody
                                                            revision={revision()}
                                                            content={activeData()?.content ?? ""}
                                                            language={activeData()?.language || entry().name}
                                                          />
                                                        )}
                                                      </Each>
                                                    </View>
                                                  }
                                                >
                                                  <Scroll class="flex-1" contentClass="p-5">
                                                    <TextView
                                                      markdown={activeData()?.content ?? ""}
                                                      selectable
                                                      class="text-foreground"
                                                    />
                                                  </Scroll>
                                                </If>
                                              </If>
                                            }
                                          >
                                            <Each of={[imageRevision(entry())]} key={(key) => key}>
                                              {(revision) => (
                                                <TablePreviewBody revision={revision()} table={activeData()!.table!} />
                                              )}
                                            </Each>
                                          </If>
                                        }
                                      >
                                        <If when={rendererFor(entry())}>
                                          {(provider) => provider().render({ get data() { return activeData()!; } })}
                                        </If>
                                      </If>
                                    }
                                  >
                                    <PdfPreviewBody
                                      path={entry().path}
                                      initialUrl={activeData()?.fileUrl ?? ""}
                                      pageCount={activeData()?.pdfPageCount ?? 1}
                                    />
                                  </If>
                                }
                              >
                                <AudioPreviewBody
                                  path={entry().path}
                                  name={entry().name}
                                  size={entry().size}
                                  kind={kindLabel(entry())}
                                  fileUrl={activeData()?.fileUrl ?? ""}
                                  onOpenExternal={() => {
                                    const target = quickLookEntry() ?? entry();
                                    closeQuickLook();
                                    openEntry(target);
                                  }}
                                />
                              </If>
                            }
                          >
                            <VideoPreviewBody
                              path={entry().path}
                              name={entry().name}
                              fileUrl={releasingVideo() ? "" : activeData()?.fileUrl ?? ""}
                              onOpenExternal={() => {
                                const target = quickLookEntry() ?? entry();
                                closeQuickLook();
                                openEntry(target);
                              }}
                            />
                          </If>
                        }
                      >
                        {/* Full-size Image or Rendered SVG Preview with double-buffered swap to eliminate white flash */}
                        <View class="flex-1 items-center justify-center p-4">
                          <View
                            testID={activeData()?.mode === "svg" ? "quick-look-svg-preview" : "quick-look-image-preview"}
                            style={activeData()?.mode === "svg" ? {
                              ...previewStyle(),
                              backgroundColor: activeTheme().theme.cssVars[svgCanvasTone()].card,
                            } : undefined}
                            class={
                              activeData()?.mode === "svg"
                                ? "relative size-full items-center justify-center overflow-hidden border border-border p-4"
                                : "relative size-full items-center justify-center"
                            }
                          >
                            <If
                              when={
                                loadedImageUrl().length > 0 &&
                                !loadedImageUrl().startsWith("blob:") &&
                                loadedImageUrl() !== imageUrl()
                              }
                            >
                              <Image
                                src={loadedImageUrl()}
                                fadeDuration={0}
                                style={{ pointerEvents: "none" }}
                                class={
                                  activeData()?.mode === "svg"
                                    ? "absolute inset-4 object-contain"
                                    : "absolute inset-0 object-contain"
                                }
                              />
                            </If>
                            <If when={transition.showImage()}>
                              <View
                                testID={transition.origin() ? "quick-look-shared" : "quick-look-static"}
                                sharedElement={transition.origin()?.key}
                                sharedResize="scale"
                                sharedTransition={imageTransition}
                                class="size-full"
                              >
                                <Image
                                  src={imageUrl() ?? ""}
                                  fadeDuration={0}
                                  style={
                                    activeData()?.mode === "image"
                                      ? { imageRendering: isPixelatedImage() ? "pixelated" : "auto" }
                                      : undefined
                                  }
                                  onLoad={({ size }) => {
                                    const url = imageUrl() ?? "";
                                    if (url) loadedImageUrl.set(url);
                                    if (activeData()?.mode === "svg") return;
                                    const p = imageRevision(entry());
                                    if (size.width > 0 && size.height > 0) {
                                      imageDims.update((m) => ({ ...m, [p]: size }));
                                    }
                                  }}
                                  onError={() => {
                                    if (localRaster()) return rasterSource.onError();
                                    const p = imageRevision(entry());
                                    imageFailed.update((m) => ({ ...m, [p]: true }));
                                  }}
                                  class="size-full object-contain"
                                />
                              </View>
                            </If>
                          </View>
                        </View>
                      </If>
                    }
                  >
                    <View class="flex-1 items-center justify-center gap-3 p-6">
                      <If when={previewFailure() !== null}>
                        <Text variant="section" class="text-foreground">{t("quickLook.failed")}</Text>
                        <Text variant="detail" class="max-w-full line-clamp-3 text-center text-muted-foreground">
                          {previewFailure()}
                        </Text>
                        <Button
                          testID="quick-look-retry"
                          label={t("common.retry")}
                          icon="refresh-cw"
                          variant="outline"
                          size="sm"
                          onPress={() => previewRes.refetch()}
                        />
                      </If>
                      <If when={showSlowLoading() || (localRaster() && imageUrl() === undefined)}>
                        <Text variant="detail" class="text-muted-foreground">{t("quickLook.loading")}</Text>
                      </If>
                    </View>
                  </If>
                }
              >
                <View class="flex-1 items-center justify-center gap-4 p-8">
                  <View style={previewStyle()} class="size-16 items-center justify-center border border-border bg-card">
                    <Icon name="lock" size={28} tone="muted" />
                  </View>
                  <View class="items-center gap-1">
                    <Text variant="page" class="text-foreground">
                      {classifyArchivePasswordError(previewRes.error()) === "invalid"
                        ? t("dialogs.wrongPasswordTitle")
                        : t("dialogs.encryptedArchiveTitle")}
                    </Text>
                    <Text variant="detail" class="text-muted-foreground">{entry().name}</Text>
                  </View>
                  <Button
                    label={t("dialogs.enterPasswordAction")}
                    variant="primary"
                    size="sm"
                    onPress={() => {
                      const target = quickLookEntry() ?? entry();
                      const inner = parseArchiveViewPath(target.path);
                      if (inner) {
                        void unlockArchiveAndRefresh(
                          inner.archivePath,
                          classifyArchivePasswordError(previewRes.error()) === "invalid",
                        );
                      }
                    }}
                  />
                </View>
              </If>
              }>
                {(preview) => (
                  <Each of={[preview()]} key={(p) => p.generation + ":" + entry().path}>
                    {(p) => p().render(entry())}
                  </Each>
                )}
              </If>
            </View>
          </View>
      </If>
      <If when={transition.proxy()}>
        {(origin) => (
          <Image
            testID="quick-look-thumbnail-transition"
            src={origin().src}
            sharedElement={origin().key}
            sharedResize="scale"
            sharedTransition={imageTransition}
            onLayout={transition.expand}
            fadeDuration={0}
            class="absolute object-contain"
            style={{
              pointerEvents: "none",
              left: origin().left,
              top: origin().top,
              width: origin().width,
              height: origin().height,
            }}
          />
        )}
      </If>
    </BaseDialog>
  );
}
