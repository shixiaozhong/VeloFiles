import { cleanup, effect, keymap, signal, View } from "nsh";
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
        variant={props.detail ? "page" : "section"}
        class={props.detail ? "text-popover-foreground" : "text-foreground"}>
        {localizedPluginText(props.plugin.name, props.plugin.nameZh)}
      </Text>
      <Text testID={`${prefix}-version`} variant="detail" class="font-normal text-muted-foreground tabular-nums">
        {`v${props.plugin.version}`}
      </Text>
      <PluginBetaBadge beta={props.plugin.beta} />
    </View>
  );
}

export function sandboxLabel(policy?: PluginSandbox, capabilities?: PluginManifest["capabilities"]): string {
  if (policy === "capabilities-v1") return (capabilities ?? []).map((cap) => sandboxLabel(cap)).join(" · ");
  switch (policy) {
    case "selected-files-v1": return t("settings.plugins.sandboxFiles");
    case "rpc-v1": return t("settings.plugins.sandboxRpc");
    case "metadata-v1": return t("settings.plugins.sandboxMetadata");
    case "preview-v1": return t("settings.plugins.sandboxPreview");
    case "transform-v1": return t("settings.plugins.sandboxTransform");
    case "workspace-tool-v1": return t("settings.plugins.sandboxWorkspaceTool");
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
    case "tool:query": return t("settings.plugins.permToolQuery");
    default: return perm;
  }
}

export function PluginAccessDialog(props: { windowId: string }) {
  const current = () => {
    const review = pluginReview();
    return review?.windowId === props.windowId ? review.manifest : null;
  };
  // The dialog stays mounted during exit. Retain only its content, never a pending decision.
  const closing = signal<PluginManifest | null>(null);
  const finish = (approved: boolean) => {
    const manifest = current();
    if (!manifest) return;
    closing.set(manifest);
    finishPluginReview(approved);
  };
  effect(() => {
    if (!current()) return;
    return keymap.bind("escape", () => finish(false), { when: "always", overFocused: true });
  });
  cleanup(() => { if (current()) finishPluginReview(false); });
  return (
    <Dialog testID="plugin-access-dialog" title={t("settings.plugins.reviewTitle")}
      open={!!current()} onOpenChange={(open) => { if (!open) finish(false); }}
      onClose={() => closing.set(null)}
      width={460}
      footer={
        <View class="flex-row items-center gap-2">
          <Button testID="plugin-review-cancel" label={t("settings.plugins.cancelPlugin")} variant="outline"
            onPress={() => finish(false)} />
          <Button testID="plugin-review-approve" label={t("settings.plugins.approvePlugin")} variant="primary"
            onPress={() => finish(true)} />
        </View>
      }>
      <If when={current() ?? closing()}>
        {(m) => (
          <View class="gap-3">
            <PluginNameWithVersion plugin={m()} />
            <View class="flex-row items-center gap-2">
              <PluginTrustBadge testID="plugin-review-trust" manifest={m()} />
              <Text class="flex-1 text-foreground">
                {m().verifiedPublisher ? t("settings.plugins.verifiedPublisher", {name: m().verifiedPublisher!}) : t("settings.plugins.officialRequired")}
              </Text>
            </View>
            <If when={m().ui}>
              <Text class="text-foreground">{t("settings.plugins.uiTrust")}</Text>
            </If>
            <If when={m().sandbox}>
              <Text class="text-foreground">{sandboxLabel(m().sandbox, m().capabilities)}</Text>
            </If>
            <Text class="font-semibold text-foreground">
              {m().runtime === "nsh-extension" ? t("settings.plugins.uiOnly") : m().permissions?.length ? t("settings.plugins.reviewPermissions") : t("settings.plugins.noPermissions")}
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
