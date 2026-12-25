import { computed, Image, View } from "nsh";
import { FileSystem } from "explorer-fs";
import { FilePreview } from "file-preview";
import { OsShell } from "os-shell";
import { folderTitleFromPath, formatBytes } from "../../format";
import { t } from "../../i18n";
import {
  archiveViewPath,
  extractCurrentArchiveAll,
  is3mfPath,
  navigate,
  parseArchiveViewPath,
  type PaneId,
} from "../../store";
import { Badge, Button, Icon, TruncatedText } from "../../ui";

export function ArchiveHeaderBanner(props: { path: string; pane: PaneId }) {
  const info = () => parseArchiveViewPath(props.path);
  const archivePath = () => info()?.archivePath ?? "";
  const innerPath = () => info()?.innerPath ?? "";
  const isThreeMf = () => is3mfPath(archivePath());

  const threeMfRes = computed(async () => {
    const p = archivePath();
    if (!isThreeMf() || !p) return null;
    return FilePreview.inspect3mfSummary(p);
  });
  const archiveTitle = () => folderTitleFromPath(archivePath());
  const archiveSubline = () =>
    innerPath()
      ? t("fileList.archiveInnerReadOnly", { path: innerPath() })
      : t("fileList.archiveRootReadOnly");
  const threeMfTitle = () => threeMfRes()?.title || archiveTitle();
  const threeMfApp = () => threeMfRes()?.application || t("fileList.threeMfPackage");
  const threeMfSummaryText = () =>
    threeMfRes()
      ? t("fileList.threeMfSummary", {
          models: threeMfRes()!.modelCount,
          gcode: threeMfRes()!.gcodeCount,
          images: threeMfRes()!.imageCount,
          size: formatBytes(threeMfRes()!.totalUncompressedBytes),
        })
      : t("fileList.inspecting3mf");

  return (
    <If when={info()}>
      <If
        when={isThreeMf()}
        else={
          <View
            testID="archive-view-banner"
            class="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border bg-background/60 px-3 py-2"
          >
            <View class="flex-1 min-w-52 overflow-hidden flex-row items-center gap-2">
              <Icon name="file-archive" size={16} tone="archive" />
              <View class="flex-1 min-w-0 overflow-hidden">
                <TruncatedText
                  text={archiveTitle()}
                  class="truncate font-semibold text-foreground"
                />
                <TruncatedText
                  text={archiveSubline()}
                  variant="detail" class="truncate text-muted-foreground"
                />
              </View>
            </View>
            <View class="shrink-0 flex-row items-center gap-1.5">
              <Button
                label={t("commandBar.extractAll")}
                icon="folder-plus"
                variant="outline"
                size="xs"
                onPress={() => void extractCurrentArchiveAll(props.pane)}
              />
              <Button
                label={t("common.exit")}
                icon="arrow-up"
                variant="ghost"
                size="xs"
                onPress={() => {
                  const parent = FileSystem.parentDir(archivePath());
                  if (parent) navigate(parent, props.pane);
                }}
              />
            </View>
          </View>
        }
      >
        <View
          testID="threemf-archive-banner"
          class="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border bg-background/70 px-3 py-2.5"
        >
          <View
            testID="threemf-banner-info"
            style={{ minWidth: 320 }}
            class="flex-1 overflow-hidden flex-row items-center gap-3"
          >
            <If
              when={threeMfRes()?.thumbnailUrl}
              else={
                <View class="size-12 shrink-0 items-center justify-center rounded-(--radius) border border-border bg-card">
                  <Icon name="file-archive" size={22} tone="archive" />
                </View>
              }
            >
              {(thumbUrl) => (
                <View class="size-12 shrink-0 items-center justify-center overflow-hidden rounded-(--radius) border border-border bg-card p-0.5">
                  <Image src={thumbUrl()} class="size-full object-contain" />
                </View>
              )}
            </If>
            <View class="flex-1 min-w-0 overflow-hidden gap-1">
              <View class="min-w-0 overflow-hidden flex-row items-center gap-2">
                <TruncatedText
                  text={threeMfTitle()}
                  variant="section" class="min-w-0 shrink truncate text-foreground"
                />
                <Badge label={threeMfApp()} class="shrink-0" />
              </View>
              <View class="min-w-0 overflow-hidden flex-row items-center gap-1.5">
                <If when={threeMfRes()?.designer}>
                  {(designer) => (
                    <TruncatedText
                      text={`${t("fileList.threeMfBy", { designer: designer() })} ·`}
                      tooltipText={t("fileList.threeMfBy", { designer: designer() })}
                      variant="detail" class="max-w-44 shrink truncate text-muted-foreground"
                    />
                  )}
                </If>
                <TruncatedText
                  text={threeMfSummaryText()}
                  variant="detail" class="min-w-0 flex-1 truncate text-muted-foreground tabular-nums"
                />
              </View>
            </View>
          </View>

          <View
            testID="threemf-banner-actions"
            class="shrink-0 flex-row flex-wrap items-center gap-1.5"
          >
            <If when={innerPath().length > 0}>
              <Button
                label={t("fileList.root")}
                variant="outline"
                size="xs"
                onPress={() => navigate(archiveViewPath(archivePath()), props.pane)}
              />
            </If>
            <If when={threeMfRes()?.hasModelsDir}>
              <Button
                label="3D"
                icon="folder"
                variant={innerPath().toLowerCase() === "3d" ? "secondary" : "outline"}
                size="xs"
                testID="threemf-jump-3d"
                onPress={() => navigate(archiveViewPath(archivePath(), "3D"), props.pane)}
              />
            </If>
            <If when={threeMfRes()?.hasMetadataDir}>
              <Button
                label={t("fileList.metadata")}
                icon="folder"
                variant={innerPath().toLowerCase() === "metadata" ? "secondary" : "outline"}
                size="xs"
                testID="threemf-jump-metadata"
                onPress={() => navigate(archiveViewPath(archivePath(), "Metadata"), props.pane)}
              />
            </If>
            <Button
              label={t("common.openInApp")}
              icon="external-link"
              variant="outline"
              size="xs"
              onPress={() => OsShell.openExternal(archivePath())}
            />
            <Button
              label={t("common.openWith")}
              variant="ghost"
              size="xs"
              onPress={() => OsShell.openWithDialog(archivePath())}
            />
          </View>
        </View>
      </If>
    </If>
  );
}
