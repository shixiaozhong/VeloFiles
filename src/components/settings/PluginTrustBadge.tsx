import { badgeStyle, focusRing } from "../../ui/chrome";
import { View } from "nsh";
import { t } from "../../i18n";
import type { PluginManifest } from "../../store/plugins";
import { Icon, Text, TooltipBubble } from "../../ui";

// Use the host's inspected manifest. Catalog entries and raw plugin.json fields
// cannot establish identity.
export function PluginTrustBadge(props: {
  manifest: PluginManifest;
  testID: string;
}) {
  const publisher = () => props.manifest.official && props.manifest.verifiedPublisher?.trim();
  const hint = () => t("settings.plugins.officialHint", { name: publisher() || "" });
  return (
    <If when={publisher()}>
      <View
        testID={props.testID}
        accessible
        focusable
        accessibilityLabel={t("settings.plugins.verifiedBadge")}
        accessibilityDescription={hint()}
        tooltip={<TooltipBubble label={hint()} placement="top" />}
        style={badgeStyle()}
        focusVisibleStyle={focusRing()}
        class="shrink-0 flex-row items-center gap-1 bg-official/10 px-1.5 py-0.5"
      >
        <Icon name="badge-check" tone="official" size={13} />
        <Text variant="caption" class="font-medium text-official">{t("settings.plugins.verifiedBadge")}</Text>
      </View>
    </If>
  );
}
