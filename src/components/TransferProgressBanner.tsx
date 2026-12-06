import { Text, View } from "nsh";
import { folderTitleFromPath, formatBytes } from "../format";
import { t } from "../i18n";
import { activeTransfer, cancelActiveTransfer, type ActiveTransferKind } from "../store";
import { Button, Icon, ProgressBar, type IconName } from "../ui";

function iconForKind(kind: ActiveTransferKind): IconName {
  if (kind === "move") return "scissors";
  if (kind === "compress" || kind === "extract") return "file-archive";
  return "copy";
}

/** Live non-blocking banner displayed above StatusBar while a background file or archive job runs. */
export function TransferProgressBanner() {
  return (
    <If when={activeTransfer()}>
      {(tx) => {
        const isIndeterminate = () => {
          const cur = tx();
          return cur.totalBytes === 0 && cur.totalItems === 0;
        };
        const ratio = () => {
          const cur = tx();
          if (cur.totalBytes > 0) {
            return Math.max(0, Math.min(1, cur.transferredBytes / cur.totalBytes));
          }
          return cur.totalItems > 0
            ? Math.max(0, Math.min(1, cur.processedItems / cur.totalItems))
            : 0;
        };
        const pct = () => Math.round(ratio() * 100);
        const heading = () => {
          const cur = tx();
          if (cur.cancelling) {
            if (cur.kind === "compress") return t("transfer.cancellingCompress");
            if (cur.kind === "extract") return t("transfer.cancellingExtract");
            return t("transfer.cancellingTransfer");
          }
          if (cur.kind === "compress") {
            return cur.targetLabel
              ? t("transfer.compressingTo", { target: cur.targetLabel })
              : t("transfer.compressingArchive");
          }
          if (cur.kind === "extract") {
            return cur.targetLabel
              ? t("transfer.extractingTarget", { target: cur.targetLabel })
              : t("transfer.extractingArchive");
          }
          const folder = folderTitleFromPath(cur.destDir);
          return cur.kind === "move"
            ? t("transfer.movingTo", { folder })
            : t("transfer.copyingTo", { folder });
        };
        const itemCounter = () => {
          const cur = tx();
          if (cur.totalItems > 0) {
            return `${Math.min(cur.processedItems + 1, cur.totalItems)} / ${cur.totalItems}`;
          }
          return cur.processedItems > 0
            ? t("statusBar.countMany", { count: cur.processedItems })
            : "";
        };
        const telemetry = () => {
          const cur = tx();
          const parts: string[] = [];
          const count = itemCounter();
          if (count) parts.push(count);
          if (cur.totalBytes > 0) {
            const bytes = `${formatBytes(cur.transferredBytes)} / ${formatBytes(cur.totalBytes)}`;
            const speed = cur.bytesPerSec > 0 ? ` · ${formatBytes(cur.bytesPerSec)}/s` : "";
            parts.push(`${bytes} (${pct()}%)${speed}`);
          } else {
            parts.push(t("common.working"));
          }
          return parts.join(" · ");
        };

        return (
          <View
            testID="transfer-progress-banner"
            class="flex-row items-center gap-3 border-t border-border bg-card px-3 py-1.5"
          >
            <Icon name={iconForKind(tx().kind)} size={14} tone="primary" />
            <View class="flex-1 min-w-0 gap-1">
              <View class="flex-row items-center justify-between gap-3">
                <Text class="truncate text-xs font-medium text-foreground">
                  {heading()}
                  {tx().currentName ? ` · ${tx().currentName}` : ""}
                </Text>
                <Text class="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {telemetry()}
                </Text>
              </View>
              <ProgressBar value={ratio()} indeterminate={isIndeterminate()} />
            </View>
            <Button
              label={tx().cancelling ? t("transfer.cancelling") : t("common.cancel")}
              variant="outline"
              size="xs"
              disabled={tx().cancelling}
              testID="transfer-cancel-btn"
              onPress={() => cancelActiveTransfer()}
            />
          </View>
        );
      }}
    </If>
  );
}