import { Text, View } from "nsh";
import { folderTitleFromPath, formatBytes } from "../format";
import { activeTransfer, cancelActiveTransfer } from "../store";
import { Button, Icon, ProgressBar } from "../ui";

/** Live non-blocking banner displayed above StatusBar while a background file copy/move runs. */
export function TransferProgressBanner() {
  return (
    <If when={activeTransfer()}>
      {(tx) => {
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
          if (cur.cancelling) return "Cancelling transfer…";
          const verb = cur.kind === "move" ? "Moving" : "Copying";
          return `${verb} to ${folderTitleFromPath(cur.destDir)}`;
        };
        const itemCounter = () => {
          const cur = tx();
          return `${Math.min(cur.processedItems + 1, cur.totalItems)} / ${cur.totalItems}`;
        };
        const telemetry = () => {
          const cur = tx();
          const bytes = `${formatBytes(cur.transferredBytes)} / ${formatBytes(cur.totalBytes)}`;
          const speed = cur.bytesPerSec > 0 ? ` · ${formatBytes(cur.bytesPerSec)}/s` : "";
          return `${bytes} (${pct()}%)${speed}`;
        };

        return (
          <View
            testID="transfer-progress-banner"
            class="flex-row items-center gap-3 border-t border-border bg-card px-3 py-1.5"
          >
            <Icon
              name={tx().kind === "move" ? "scissors" : "copy"}
              size={14}
              tone="primary"
            />
            <View class="flex-1 min-w-0 gap-1">
              <View class="flex-row items-center justify-between gap-3">
                <Text class="truncate text-xs font-medium text-foreground">
                  {heading()}
                  {tx().currentName ? ` · ${tx().currentName}` : ""}
                </Text>
                <Text class="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {itemCounter()} · {telemetry()}
                </Text>
              </View>
              <ProgressBar value={ratio()} />
            </View>
            <Button
              label={tx().cancelling ? "Cancelling" : "Cancel"}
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
