import { cleanup, View } from "nsh";
import { t } from "../../i18n";
import { finishPluginReview, pluginReview, localizedPluginText } from "../../store";
import type { PluginPermission } from "../../store/plugins";
import { Badge, Button, Dialog, Text } from "../../ui";
import { PluginTrustBadge } from "./PluginTrustBadge";

export function permissionLabel(perm: PluginPermission): string {
  switch (perm) {
    case "fs:read": return t("settings.plugins.permRead");
    case "fs:read-selected": return t("settings.plugins.readSelected");
    case "fs:write": return t("settings.plugins.permWrite");
    case "fs:delete": return t("settings.plugins.trashPermission");
    case "clipboard:read": return t("settings.plugins.readClipboard");
    case "clipboard:write": return t("settings.plugins.writeClipboard");
    case "shell:exec": return t("settings.plugins.permExec");
    default: return perm;
  }
}

export function PluginAccessDialog(props: { windowId: string }) {
  const current = () => pluginReview()?.windowId === props.windowId ? pluginReview()?.manifest : null;
  cleanup(() => { if (current()) finishPluginReview(false); });
  return (
    <Dialog testID="plugin-access-dialog" title={t("settings.plugins.reviewTitle")}
      open={!!current()} onOpenChange={(open) => { if (!open && current()) finishPluginReview(false); }}
      class="w-[460px]"
      footer={
        <View class="flex-row items-center gap-2">
          <Button testID="plugin-review-cancel" label={t("settings.plugins.cancelPlugin")} variant="outline"
            onPress={() => finishPluginReview(false)} />
          <Button testID="plugin-review-approve" label={t("settings.plugins.approvePlugin")} variant="primary"
            onPress={() => finishPluginReview(true)} />
        </View>
      }>
      <If when={current()}>
        {(m) => (
          <View class="gap-3">
            <View class="gap-1">
              <Text class="text-sm font-semibold text-foreground">{localizedPluginText(m().name, m().nameZh)}</Text>
              <Text class="text-xs text-muted-foreground">{m().id} · v{m().version}</Text>
            </View>
            <View class="flex-row items-center gap-2">
              <PluginTrustBadge testID="plugin-review-trust" manifest={m()} />
              <Text class="flex-1 text-xs text-foreground">
                {m().verifiedPublisher ? t("settings.plugins.verifiedPublisher", {name: m().verifiedPublisher!}) : t("settings.plugins.reviewWarning")}
              </Text>
            </View>
            <If when={m().runtime === "sidecar"}>
              <Text class="text-xs text-foreground">{m().sandbox === "selected-files-v1" ? t("settings.plugins.sandboxFiles") : t("settings.plugins.nativeAccess")}</Text>
            </If>
            <Text class="text-xs font-semibold text-foreground">
              {m().permissions?.length ? t("settings.plugins.reviewPermissions") : t("settings.plugins.noPermissions")}
            </Text>
            <View class="flex-row flex-wrap gap-2">
              <Each of={m().permissions ?? []} key={(p) => p}>
                {(p) => <Badge label={permissionLabel(p())} tone="muted" />}
              </Each>
            </View>
          </View>
        )}
      </If>
    </Dialog>
  );
}
