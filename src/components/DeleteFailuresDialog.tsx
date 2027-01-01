import { linkedSignal, Scroll, View } from "nsh";
import { localizeNativeError, t } from "../i18n";
import { activeDialog, closeDialog } from "../store/actionsCore";
import {
  deleteFailureDetails, permanentFallbackCount, permanentlyDeleteFailures, retryDeleteFailures,
} from "../store/actionsDelete";
import { Button, Dialog, Text } from "../ui";

const PAGE_SIZE = 20;

export function DeleteFailuresDialog() {
  const task = () => {
    const dialog = activeDialog();
    return dialog?.kind === "deleteFailures" ? dialog.task : undefined;
  };
  const state = () => {
    const row = task();
    return row && deleteFailureDetails(row);
  };
  const page = linkedSignal(() => {
    void task();
    return 0;
  });
  const items = () => state()?.items() ?? [];
  const pages = () => Math.ceil(items().length / PAGE_SIZE);
  const visible = () => items().slice(page() * PAGE_SIZE, (page() + 1) * PAGE_SIZE);
  const permanent = () => task()?.kind === "delete";
  const fallbackCount = () => {
    const row = task();
    return row ? permanentFallbackCount(row) : 0;
  };
  function deleteFailed() {
    const row = task();
    if (!row || state()?.busy()) return;
    closeDialog();
    void permanentlyDeleteFailures(row);
  }
  function retry(path?: string) {
    const row = task();
    if (!row || state()?.busy()) return;
    closeDialog();
    void retryDeleteFailures(row, path);
  }
  return (
    <Dialog
      open={!!task()}
      onOpenChange={(open) => { if (!open) closeDialog(); }}
      testID="delete-failures-dialog"
      title={t("actions.deleteDetailsTitle")}
      description={permanent() ? t("common.deletePermanently") : t("common.moveToRecycleBin")}
      width={620}
      footer={
        <View class="w-full flex-row flex-wrap items-center justify-end gap-2">
          <If when={pages() > 1}>
            <Button size="xs" label={t("actions.previousFailures")} disabled={page() === 0}
              onPress={() => page.set(page() - 1)} />
            <Text variant="detail" class="text-muted-foreground">{page() + 1} / {pages()}</Text>
            <Button size="xs" label={t("actions.nextFailures")} disabled={page() + 1 >= pages()}
              onPress={() => page.set(page() + 1)} />
          </If>
          <View class="flex-1" />
          <If when={fallbackCount() > 0}>
            <Button size="md" variant="outline" testID="delete-failed-permanently"
              label={t("actions.deleteFailedPermanently", { count: fallbackCount() })}
              disabled={state()?.busy()} onPress={deleteFailed} />
          </If>
          <Button size="md" variant="secondary" label={t("common.close")} onPress={closeDialog} />
          <Button size="md" variant={permanent() ? "danger" : "primary"} testID="delete-details-retry-all"
            label={t("actions.retryFailed")} disabled={state()?.busy()} onPress={() => retry()} />
        </View>
      }
    >
      <Scroll class="max-h-[320px] w-full">
        <Each of={visible()} key={(item) => item.path}>
          {(item, index) => (
            <View class="w-full flex-row items-center gap-3 border-t border-border py-2">
              <View class="min-w-0 flex-1 gap-1">
                <Text class="text-foreground">{item().path}</Text>
                <Text variant="detail" class="text-muted-foreground">{localizeNativeError(item().error)}</Text>
              </View>
              <Button size="sm" variant="outline" testID={`delete-retry-item-${index()}`}
                label={t("common.retry")} disabled={state()?.busy()} onPress={() => retry(item().path)} />
            </View>
          )}
        </Each>
      </Scroll>
    </Dialog>
  );
}
