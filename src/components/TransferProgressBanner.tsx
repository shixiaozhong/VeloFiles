import { computed, Scroll, signal, View } from "nsh";
import { folderTitleFromPath, formatBytes } from "../format";
import { t } from "../i18n";
import {
  activeTransfers,
  cancelActiveTransfer,
  showToast,
  togglePauseActiveTransfer,
  type ActiveTransferKind,
  type ActiveTransferProgress,
} from "../store";
import { logWarn } from "../logger";
import {
  clearFinishedTasks,
  finishedTasks,
  inlineTasks,
  type BackgroundTask,
  type FinishedTask,
} from "../store/backgroundTasks";
import { Button, Icon, IconButton, ProgressBar, Text, type IconName } from "../ui";

function iconForKind(kind: ActiveTransferKind): IconName {
  if (kind === "move") return "scissors";
  if (kind === "compress" || kind === "extract") return "file-archive";
  if (kind === "delete" || kind === "trash") return "trash-2";
  return "copy";
}

function TransferProgressRow(props: { tx: ActiveTransferProgress; isPrimary: boolean }) {
  const isIndeterminate = () => props.tx.totalBytes === 0 && props.tx.totalItems === 0;
  const isPaused = () => Boolean(props.tx.paused) && !props.tx.cancelling;
  const canPause = () => props.tx.kind === "copy" || props.tx.kind === "move";
  const ratio = () => {
    const cur = props.tx;
    if (cur.totalBytes > 0) {
      return Math.max(0, Math.min(1, cur.transferredBytes / cur.totalBytes));
    }
    return cur.totalItems > 0
      ? Math.max(0, Math.min(1, cur.processedItems / cur.totalItems))
      : 0;
  };
  const pct = () => Math.round(ratio() * 100);
  const heading = () => {
    const cur = props.tx;
    if (cur.cancelling) {
      if (cur.kind === "compress") return t("transfer.cancellingCompress");
      if (cur.kind === "extract") return t("transfer.cancellingExtract");
      if (cur.kind === "delete") return t("transfer.cancellingDelete");
      if (cur.kind === "trash") return t("transfer.cancellingTrash");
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
    if (cur.kind === "delete") {
      return cur.targetLabel
        ? t("transfer.deletingTarget", { target: cur.targetLabel })
        : t("transfer.deletingItems");
    }
    if (cur.kind === "trash") {
      return cur.targetLabel
        ? t("transfer.trashingTarget", { target: cur.targetLabel })
        : t("transfer.trashingItems");
    }
    const folder = folderTitleFromPath(cur.destDir);
    const action =
      cur.kind === "move"
        ? t("transfer.movingTo", { folder })
        : t("transfer.copyingTo", { folder });
    return cur.paused ? `${t("transfer.paused")} · ${action}` : action;
  };
  const itemCounter = () => {
    const cur = props.tx;
    if (cur.totalItems > 0) {
      return `${Math.min(cur.processedItems + 1, cur.totalItems)} / ${cur.totalItems}`;
    }
    return cur.processedItems > 0
      ? t("statusBar.countMany", { count: cur.processedItems })
      : "";
  };
  const telemetry = () => {
    const cur = props.tx;
    const parts: string[] = [];
    const count = itemCounter();
    if (count) parts.push(count);
    if (cur.totalBytes > 0) {
      const bytes = `${formatBytes(cur.transferredBytes)} / ${formatBytes(cur.totalBytes)}`;
      const suffix = isPaused()
        ? ` · ${t("transfer.paused")}`
        : cur.bytesPerSec > 0
          ? ` · ${formatBytes(cur.bytesPerSec)}/s`
          : "";
      parts.push(`${bytes} (${pct()}%)${suffix}`);
    } else {
      parts.push(isPaused() ? t("transfer.paused") : t("common.working"));
    }
    return parts.join(" · ");
  };

  return (
    <View
      testID={props.isPrimary ? "transfer-progress-banner" : `transfer-progress-banner-${props.tx.taskKey}`}
      class="flex-row items-center gap-3 border-t border-border bg-card px-3 py-1.5"
    >
      <Icon
        name={isPaused() ? "pause" : iconForKind(props.tx.kind)}
        size={14}
        tone={
          props.tx.kind === "delete" ? "destructive" : isPaused() ? "warning" : "primary"
        }
      />
      <View class="flex-1 min-w-0 gap-1">
        <View class="flex-row items-center justify-between gap-3">
          <Text class="truncate text-xs font-medium text-foreground">
            {heading()}
            {props.tx.currentName ? ` · ${props.tx.currentName}` : ""}
          </Text>
          <Text class="shrink-0 text-xs text-muted-foreground tabular-nums">
            {telemetry()}
          </Text>
        </View>
        <ProgressBar
          value={ratio()}
          indeterminate={isIndeterminate() && !isPaused()}
          tone={
            props.tx.kind === "delete" ? "destructive" : isPaused() ? "warning" : "primary"
          }
        />
      </View>
      <View class="flex-row items-center gap-1.5">
        <If when={canPause()}>
          <Button
            icon={isPaused() ? "play" : "pause"}
            label={isPaused() ? t("transfer.resume") : t("transfer.pause")}
            variant="outline"
            size="xs"
            disabled={props.tx.cancelling}
            testID={
              props.isPrimary
                ? "transfer-pause-btn"
                : `transfer-pause-btn-${props.tx.taskKey}`
            }
            onPress={() => togglePauseActiveTransfer(props.tx.taskKey)}
          />
        </If>
        <Button
          label={props.tx.cancelling ? t("transfer.cancelling") : t("common.cancel")}
          variant="outline"
          size="xs"
          disabled={props.tx.cancelling}
          testID={props.isPrimary ? "transfer-cancel-btn" : `transfer-cancel-btn-${props.tx.taskKey}`}
          onPress={() => cancelActiveTransfer(props.tx.taskKey)}
        />
      </View>
    </View>
  );
}

function PendingRow(props: { task: BackgroundTask }) {
  const queued = () => props.task.status === "queued";
  const cancelling = () => props.task.status === "cancelling";
  const cancel = () => {
    try {
      props.task.cancel?.();
    } catch (err) {
      logWarn("tasks", "Could not cancel operation", err);
      showToast(t("tasks.controlFailed"), "error");
    }
  };
  return (
    <View
      testID={queued() ? "transfer-queued" : "operation-progress"}
      class="shrink-0 flex-row items-center gap-3 border-t border-border bg-card px-3 py-1.5"
    >
      <Icon name="timer" size={14} tone={queued() ? "muted" : "primary"} />
      <Text class="min-w-0 flex-1 truncate text-xs font-medium">
        {t(`tasks.kind.${props.task.kind}`)}
        {props.task.label ? ` · ${props.task.label}` : ""}
      </Text>
      <If when={props.task.progress !== undefined && !queued()}>
        <ProgressBar class="w-24" value={props.task.progress ?? 0} />
      </If>
      <Text class="text-xs text-muted-foreground">{t(`tasks.${props.task.status}`)}</Text>
      <If when={Boolean(props.task.cancel)}>
        <Button
          testID={queued() ? "transfer-queued-cancel" : "operation-cancel"}
          label={t("common.cancel")}
          variant="outline"
          size="xs"
          disabled={cancelling()}
          onPress={cancel}
        />
      </If>
    </View>
  );
}

function ResultLabel(props: { task: FinishedTask }) {
  const failed = () => props.task.status === "failed";
  const completed = () => props.task.status === "completed";
  return (
    <View class="min-w-0 flex-1 flex-row items-center gap-2">
      <Icon
        name={completed() ? "check" : failed() ? "alert-circle" : "x"}
        tone={completed() ? "success" : failed() ? "destructive" : "muted"}
        size={14}
      />
      <Text class={failed() ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
        {t(`tasks.${props.task.status}`)}
      </Text>
      <Text class="min-w-0 flex-1 truncate text-xs">
        {t(`tasks.kind.${props.task.kind}`)}
        {props.task.label ? ` · ${props.task.label}` : ""}
      </Text>
    </View>
  );
}

function FinishedRows() {
  const results = computed(finishedTasks);
  const expanded = signal(false);
  return (
    <If when={results()[0]}>
      {(latest) => (
        <View testID="transfer-results" class="shrink-0 border-t border-border bg-card">
          <View class="flex-row items-center gap-2 px-3 py-1">
            <ResultLabel task={latest()} />
            <If when={results().length > 1}>
              <Button
                size="xs"
                testID="transfer-results-toggle"
                icon={expanded() ? "chevron-up" : "chevron-down"}
                label={t("tasks.finishedCount", { count: results().length })}
                onPress={() => expanded.set(!expanded())}
              />
            </If>
            <IconButton
              icon="x"
              size="xs"
              testID="tasks-clear-finished"
              accessibilityLabel={t("tasks.clearFinished")}
              onPress={() => {
                expanded.set(false);
                clearFinishedTasks();
              }}
            />
          </View>
          <If when={expanded() && results().length > 1}>
            <Scroll class="max-h-[112px] w-full">
              <Each of={results().slice(1)}>
                {(task) => (
                  <View class="flex-row items-center px-3 py-1.5">
                    <ResultLabel task={task()} />
                  </View>
                )}
              </Each>
            </Scroll>
          </If>
        </View>
      )}
    </If>
  );
}

/** One bounded area for transfers, waiting operations and session results. */
export function TransferProgressBanner(props: { onHeightChange: (height: number) => void }) {
  const pending = computed(() => inlineTasks().map((task) => ({ ...task })));
  return (
    <View class="w-full shrink-0" onLayout={(e) => props.onHeightChange(e.bounds.size.height)}>
      <If when={activeTransfers().length > 0 || pending().length > 0}>
        <Scroll class="max-h-[168px] w-full">
          <Each of={activeTransfers()} key={(tx) => tx.taskKey}>
            {(tx, idx) => <TransferProgressRow tx={tx()} isPrimary={idx() === 0} />}
          </Each>
          <Each of={pending()} key={(task) => task.id}>
            {(task) => <PendingRow task={task()} />}
          </Each>
        </Scroll>
      </If>
      <FinishedRows />
    </View>
  );
}
