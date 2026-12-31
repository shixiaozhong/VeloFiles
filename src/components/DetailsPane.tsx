import { PluginViews } from "./ExtensionSlots";
import { rendererFor } from "../store/plugins/extensions/kernel";
import { panelStyle, rowShape } from "../ui/chrome";
import { computed, Image, Scroll, signal, View } from "nsh";
import type { FileEntry } from "explorer-fs";
import { FilePreview } from "file-preview";
import { OsShell } from "os-shell";
import {
  canShowShellThumbnail,
  folderTitleFromPath,
  formatBytes,
  formatDate,
  isPreviewableImage,
  isSvgEntry,
  kindLabel,
} from "../format";
import { t } from "../i18n";
import { FileEntryIcon } from "./FileEntryIcon";
import { createRasterSource, imageRevision } from "./preview/rasterSource";
import { createPluginImage } from "./preview/pluginImage";
import { DETAILS_THUMBNAIL_EDGE } from "./file-list/shellThumbnailCache";
import { requestSettingsSection } from "./settings/settingsShared";
import {
  archivePasswordsVersion,
  currentPath,
  findRecommendedPluginForExt,
  getArchivePassword,
  inspectFileWithPlugins,
  isArchiveView,
  isBrowsableArchivePath,
  openArchiveInExplorer,
  openEntry,
  openQuickLook,
  openSettings,
  parseArchiveViewPath,
  previewDetailsPaneText,
  primarySelectedEntry,
  rawEntries,
  selectedEntries,
} from "../store";
import { Badge, Button, Icon, Separator, Text } from "../ui";


function PropertyRow(props: { label: string; value: string; mono?: boolean }) {
  return (
    <View class="gap-0.5">
      <Text variant="detail" class="text-muted-foreground">{props.label}</Text>
      <Text
        class={`select-text line-clamp-3 text-foreground ${props.mono ? "font-mono" : ""}`}
      >
        {props.value}
      </Text>
    </View>
  );
}

export function DetailsPane() {
  const imageMeta = signal<Record<string, { width: number; height: number }>>({});
  const imageFailed = signal<Record<string, boolean>>({});
  const renderer = computed(() => {
    const entry = primarySelectedEntry();
    return entry && !isArchiveView(entry.path) ? rendererFor(entry) : undefined;
  });
  const detailProvider = () => {
    const provider = renderer();
    return provider?.detailsEnabled() ? provider : undefined;
  };
  // A UI renderer owns its settings (including an explicit opt-out of compact previews).
  const pluginImage = createPluginImage(() => renderer() ? null : primarySelectedEntry(), "detailsImage");
  const builtinEntry = () => pluginImage.url() === "" ? primarySelectedEntry() : null;

  const textPreview = computed(async () => {
    if (!previewDetailsPaneText()) return null;
    const entry = builtinEntry();
    if (!entry || entry.isDir || entry.size === 0 || isArchiveView(entry.path)) return null;
    const ext = entry.extension.toLowerCase();
    if (
      entry.kind === "image" ||
      entry.kind === "audio" ||
      entry.kind === "video" ||
      entry.kind === "archive" ||
      entry.kind === "executable" ||
      renderer() ||
      ext === "pdf"
    ) {
      return null;
    }
    return FilePreview.readText(entry.path, 8192);
  });

  const embeddedThumb = computed(async () => {
    const entry = builtinEntry();
    if (!entry || entry.isDir || isArchiveView(entry.path)) return "";
    if (entry.extension.toLowerCase() !== "3mf") return "";
    return FilePreview.thumbnailUrl(entry.path);
  });

  const shellThumb = computed(async () => {
    const entry = builtinEntry();
    if (!entry || isArchiveView(entry.path) || !canShowShellThumbnail(entry)) {
      return "";
    }
    void entry.modifiedMs;
    void entry.size;
    return (await OsShell.fileThumbnail(entry.path, DETAILS_THUMBNAIL_EDGE)) ?? "";
  });

  const svgPreview = computed(async () => {
    const entry = builtinEntry();
    if (!entry || entry.isDir || isArchiveView(entry.path) || !isSvgEntry(entry)) {
      return null;
    }
    void entry.modifiedMs;
    void entry.size;
    return FilePreview.renderSvg(entry.path, 512);
  });

  const archiveImageRes = computed(async () => {
    const entry = primarySelectedEntry();
    if (!entry || entry.isDir || !isArchiveView(entry.path) || !isPreviewableImage(entry)) {
      return null;
    }
    const parsed = parseArchiveViewPath(entry.path);
    if (!parsed || !parsed.innerPath) return null;
    void archivePasswordsVersion();
    const res = await FilePreview.inspectArchiveEntry(
      parsed.archivePath,
      parsed.innerPath,
      1024,
      getArchivePassword(parsed.archivePath),
    );
    return {
      fileUrl: res.fileUrl,
      width: res.svgWidth,
      height: res.svgHeight,
    };
  });

  const detailResult = computed(async () => {
    const provider = detailProvider();
    const entry = primarySelectedEntry();
    if (!entry || !provider) return null;
    provider.revision();
    return (await inspectFileWithPlugins(entry, 1024)).data;
  });

  const localRaster = computed(() => {
    const entry = builtinEntry();
    return entry && isPreviewableImage(entry) && !isSvgEntry(entry) && !isArchiveView(entry.path)
      ? entry : null;
  });
  const rasterSource = createRasterSource(localRaster);

  const previewImageSrc = (entry: FileEntry) => {
    const pluginUrl = pluginImage.url();
    if (pluginUrl !== "") return pluginUrl ?? "";
    if (isArchiveView(entry.path)) {
      return isPreviewableImage(entry) ? (archiveImageRes()?.fileUrl ?? "") : "";
    }
    if (isSvgEntry(entry)) {
      return svgPreview()?.imageUrl ?? "";
    }
    if (isPreviewableImage(entry)) return rasterSource.url() ?? "";
    if (canShowShellThumbnail(entry)) return shellThumb() ?? "";
    if (!entry.isDir && entry.extension.toLowerCase() === "3mf") {
      return embeddedThumb() ?? "";
    }
    return "";
  };

  const previewDimensions = (entry: FileEntry): { width: number; height: number } | undefined => {
    // A scaled preview does not tell us the original document's dimensions.
    if (pluginImage.url() !== "") return undefined;
    if (isSvgEntry(entry)) {
      if (isArchiveView(entry.path)) {
        const res = archiveImageRes();
        if (res && res.width > 0 && res.height > 0) {
          return { width: res.width, height: res.height };
        }
        return undefined;
      }
      const res = svgPreview();
      if (res && res.width > 0 && res.height > 0) {
        return { width: res.width, height: res.height };
      }
      return undefined;
    }
    return imageMeta()[imageRevision(entry)];
  };

  const folderCount = () => rawEntries().filter((e) => e.isDir).length;
  const fileCount = () => rawEntries().filter((e) => !e.isDir).length;
  const totalBytes = () =>
    rawEntries().reduce((acc, e) => acc + (e.isDir ? 0 : e.size), 0);

  return (
    <Scroll class="flex-1 bg-transparent" contentClass="p-4 gap-4">
      <If
        when={primarySelectedEntry()}
        else={
          /* Current directory summary when nothing is selected */
          <View class="gap-4">
            <View class="items-center gap-2 pt-2">
              <View style={rowShape()} class="size-16 items-center justify-center bg-muted/60">
                <Icon name="folder" size={34} tone="folder" />
              </View>
              <Text variant="section" class="text-center text-foreground">
                {folderTitleFromPath(currentPath())}
              </Text>
              <Badge label={t("detailsPane.currentFolder")} />
            </View>
            <Separator />
            <View class="gap-3">
              <PropertyRow label={t("common.location")} value={currentPath()} mono />
              <PropertyRow
                label={t("detailsPane.contents")}
                value={t("detailsPane.contentsValue", {
                  folders: folderCount(),
                  files: fileCount(),
                })}
              />
              <PropertyRow label={t("detailsPane.filesTotalSize")} value={formatBytes(totalBytes())} />
            </View>
          </View>
        }
      >
        {(entry) => {
          const extraCount = () => selectedEntries().length - 1;
          return (
            <View class="gap-4">
              {/* Header icon / 3D viewport / image thumbnail & name */}
              <View class="items-center gap-2 pt-2">
                <If
                  when={detailProvider()}
                  else={
                    <If
                      when={!!pluginImage.url() || (previewImageSrc(entry()).length > 0 && !imageFailed()[imageRevision(entry())])}
                      else={
                        <View style={rowShape()} class="size-16 items-center justify-center bg-muted/60">
                          <FileEntryIcon entry={entry()} size={32} />
                        </View>
                      }
                    >
                      <View
                        testID="details-image-preview"
                        style={panelStyle("card")}
                        class={`h-44 w-full items-center justify-center overflow-hidden border p-2 ${
                          isSvgEntry(entry()) ? "bg-card" : "bg-background"
                        }`}
                      >
                        <Image
                          src={previewImageSrc(entry())}
                          onLoad={({ size }) => {
                            if (pluginImage.url() || isSvgEntry(entry())) return;
                            const p = imageRevision(entry());
                            if (size.width > 0 && size.height > 0) {
                              imageMeta.update((m) => ({ ...m, [p]: size }));
                            }
                          }}
                          onError={() => {
                            if (pluginImage.url()) return pluginImage.onError();
                            if (localRaster()) return rasterSource.onError();
                            const p = imageRevision(entry());
                            imageFailed.update((m) => ({ ...m, [p]: true }));
                          }}
                          class="size-full object-contain"
                        />
                      </View>
                    </If>
                  }
                >
                  {(provider) => provider().compact({
                    get data() { return detailResult(); },
                    get pending() { return detailResult.state() === "pending"; },
                  })}
                </If>
                <Text
                  variant="section" class="select-text text-center text-foreground"
                >
                  {entry().name}
                </Text>
                <View class="flex-row items-center gap-1.5">
                  <Badge label={kindLabel(entry())} />
                  <If when={extraCount() > 0}>
                    <Badge label={t("detailsPane.moreSelected", { count: extraCount() })} />
                  </If>
                </View>
                <If when={!entry().isDir && findRecommendedPluginForExt(entry().extension)}>
                  <Button
                    testID="details-open-plugins-btn"
                    label={t("settings.plugins.browsePlugins")}
                    icon="puzzle"
                    variant="outline"
                    size="xs"
                    onPress={() => {
                      requestSettingsSection("plugins");
                      openSettings();
                    }}
                  />
                </If>
              </View>

              <View class="flex-row gap-2">
                <If
                  when={!entry().isDir && isBrowsableArchivePath(entry().path)}
                  else={
                    <>
                      <Button
                        label={t("common.quickLook")}
                        icon="eye"
                        variant="outline"
                        size="sm"
                        class="min-w-0 flex-1 overflow-hidden"
                        onPress={() => openQuickLook(entry())}
                      />
                      <Button
                        label={t("common.open")}
                        icon={entry().isDir ? "folder" : "external-link"}
                        variant="secondary"
                        size="sm"
                        class="min-w-0 flex-1 overflow-hidden"
                        onPress={() => openEntry(entry())}
                      />
                    </>
                  }
                >
                  <Button
                    label={t("detailsPane.browse")}
                    icon="folder-open"
                    variant="outline"
                    size="sm"
                    class="min-w-0 flex-1 overflow-hidden"
                    onPress={() => openArchiveInExplorer(entry().path)}
                  />
                  <Button
                    label={t("common.open")}
                    tooltip={t("common.openInApp")}
                    icon="external-link"
                    variant="secondary"
                    size="sm"
                    class="min-w-0 flex-1 overflow-hidden"
                    onPress={() => OsShell.openExternal(entry().path)}
                  />
                </If>
              </View>

              <Separator />

              {/* Metadata */}
              <View class="gap-3">
                <Each of={detailProvider()?.metadata(detailResult()) ?? []} key={(item) => item.label}>
                  {(item) => <PropertyRow label={item().label} value={item().value} />}
                </Each>
                <If when={previewDimensions(entry())}>
                  {(dims) => (
                    <PropertyRow
                      label={t("detailsPane.dimensions")}
                      value={`${dims().width} × ${dims().height} px`}
                    />
                  )}
                </If>
                <If when={!entry().isDir}>
                  <PropertyRow label={t("common.size")} value={formatBytes(entry().size)} />
                </If>
                <PropertyRow label={t("common.dateModified")} value={formatDate(entry().modifiedMs)} />
                <PropertyRow label={t("common.path")} value={entry().path} mono />
              </View>

              {/* Quick text preview for code/document files */}
              <If when={!entry().isDir && (textPreview() || textPreview.state() === "pending")}>
                <View class="gap-2">
                  <Separator />
                  <View class="flex-row items-center justify-between">
                    <Text variant="detail" class="font-medium text-muted-foreground">{t("common.preview")}</Text>
                    <If when={textPreview()?.truncated}>
                      <Text variant="detail" class="text-muted-foreground">{t("detailsPane.first8kb")}</Text>
                    </If>
                  </View>
                  <If
                    when={textPreview.state() === "pending" && !textPreview()}
                    else={
                      <If
                        when={textPreview()?.isBinary}
                        else={
                          <View class="max-h-64 rounded-(--radius) border border-border bg-background p-2.5 overflow-hidden">
                            <Text
                              class="select-text font-mono text-foreground"
                            >
                              {textPreview()?.content ?? ""}
                            </Text>
                          </View>
                        }
                      >
                        <Text variant="detail" class="text-muted-foreground">
                          {t("detailsPane.binaryUnavailable")}
                        </Text>
                      </If>
                    }
                  >
                    <Text variant="detail" class="text-muted-foreground">{t("detailsPane.readingPreview")}</Text>
                  </If>
                </View>
              </If>
            </View>
          );
        }}
      </If>
    <PluginViews slot="details.sections" />
    </Scroll>
  );
}
