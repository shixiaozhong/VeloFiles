import { effect, Image, resource, signal, View } from "nsh";
import { FilePreview } from "file-preview";
import { t } from "../../i18n";
import { Button, Text } from "../../ui";

export function PdfPreviewBody(props: {
  path: string;
  initialUrl: string;
  pageCount: number;
}) {
  const pageIndex = signal(0);

  effect(() => {
    props.path;
    pageIndex.set(0);
  });

  const pageRes = resource(
    () => {
      const idx = pageIndex();
      return idx === 0 ? undefined : `${props.path}\0${idx}`;
    },
    async (key) => {
      const sep = key.lastIndexOf("\0");
      const path = key.slice(0, sep);
      const idx = Number(key.slice(sep + 1));
      return FilePreview.renderPdfPage(path, idx, 1200);
    },
  );

  const currentUrl = () => (pageIndex() === 0 ? props.initialUrl : pageRes()?.imageUrl ?? "");
  const totalPages = () => Math.max(1, props.pageCount);
  const canPrev = () => pageIndex() > 0;
  const canNext = () => pageIndex() + 1 < totalPages();

  return (
    <View class="flex-1 min-h-0">
      <If when={totalPages() > 1}>
        <View class="h-9 flex-row items-center justify-center gap-3 border-b border-border bg-card px-4">
          <Button
            label={t("quickLook.pdfPrev")}
            icon="arrow-left"
            variant="outline"
            size="xs"
            disabled={!canPrev()}
            onPress={() => pageIndex.update((i) => Math.max(0, i - 1))}
          />
          <Text class="text-xs font-medium text-foreground tabular-nums">
            {t("quickLook.pdfPageOf", { current: pageIndex() + 1, total: totalPages() })}
          </Text>
          <Button
            label={t("quickLook.pdfNext")}
            trailingIcon="arrow-right"
            variant="outline"
            size="xs"
            disabled={!canNext()}
            onPress={() => pageIndex.update((i) => Math.min(totalPages() - 1, i + 1))}
          />
        </View>
      </If>

      <View class="flex-1 min-h-0 items-center justify-center bg-muted/35 p-4">
        <If
          when={pageIndex() > 0 && pageRes.state() === "pending" && !currentUrl()}
          else={
            <If when={currentUrl().length > 0}>
              <View class="size-full items-center justify-center">
                <Image
                  src={currentUrl()}
                  class="size-full object-contain"
                />
              </View>
            </If>
          }
        >
          <Text class="text-sm text-muted-foreground">
            {t("quickLook.pdfRendering", { page: pageIndex() + 1 })}
          </Text>
        </If>
      </View>
    </View>
  );
}
