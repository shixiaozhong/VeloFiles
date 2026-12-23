import { cleanup, View } from "nsh";
import { t } from "../../i18n";
import { finishPluginReview, pluginReview, localizedPluginText } from "../../store";
import type { PluginManifest, PluginPermission, PluginSandbox } from "../../store/plugins";
import { Badge, Button, Dialog, Text } from "../../ui";
import { PluginBetaBadge } from "./PluginBetaBadge";
import { PluginTrustBadge } from "./PluginTrustBadge";

export function PluginNameWithVersion(props: {
  plugin: Pick<PluginManifest, "name" | "nameZh" | "version" | "beta">;
  detail?: boolean;
}) {
  const prefix = props.detail ? "plugin-detail" : "plugin-review";
  return (
    <View class="flex-row flex-wrap items-center gap-x-2">
      <Text testID={`${prefix}-name`} role="header"
        class={props.detail ? "text-base font-semibold text-popover-foreground" : "text-sm font-semibold text-foreground"}>
        {localizedPluginText(props.plugin.name, props.plugin.nameZh)}
      </Text>
      <Text testID={`${prefix}-version`} class="text-xs font-normal text-muted-foreground tabular-nums">
        {`v${props.plugin.version}`}
      </Text>
      <PluginBetaBadge beta={props.plugin.beta} />
    </View>
  );
}

export function sandboxLabel(policy?: PluginSandbox): string {
  switch (policy) {
    case "selected-files-v1": return t("settings.plugins.sandboxFiles");
    case "metadata-v1": return t("settings.plugins.sandboxMetadata");
    case "preview-v1": return t("settings.plugins.sandboxPreview");
    case "transform-v1": return t("settings.plugins.sandboxTransform");
    case "repository-status-v1": return t("settings.plugins.sandboxRepository");
    case "directory-plan-v1": return t("settings.plugins.sandboxPlan");
    case "directory-query-v1": return t("settings.plugins.sandboxQuery");
    default: return t("settings.plugins.officialRequired");
  }
}

export function permissionLabel(perm: PluginPermission): string {
  switch (perm) {
    case "fs:read": return t("settings.plugins.permRead");
    case "fs:read-selected": return t("settings.plugins.readSelected");
    case "fs:write": return t("settings.plugins.permWrite");
    case "fs:delete": return t("settings.plugins.trashPermission");
    case "clipboard:read": return t("settings.plugins.readClipboard");
    case "clipboard:write": return t("settings.plugins.writeClipboard");
    case "git:status": return t("settings.plugins.permGitStatus");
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
            <PluginNameWithVersion plugin={m()} />
            <View class="flex-row items-center gap-2">
              <PluginTrustBadge testID="plugin-review-trust" manifest={m()} />
              <Text class="flex-1 text-xs text-foreground">
                {m().verifiedPublisher ? t("settings.plugins.verifiedPublisher", {name: m().verifiedPublisher!}) : t("settings.plugins.officialRequired")}
              </Text>
            </View>
            <Text class="text-xs text-foreground">
              {sandboxLabel(m().sandbox)}
            </Text>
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
