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
  const publisher = () => props.manifest.verifiedPublisher?.trim();
  const official = () => !!publisher() && props.manifest.official === true;
  const label = () => official() ? t("settings.plugins.officialBadge")
    : publisher() ? t("settings.plugins.signedBadge") : t("settings.plugins.unsigned");
  const hint = () => {
    const name = publisher();
    if (!name) return t("settings.plugins.unsignedHint");
    return t(official() ? "settings.plugins.officialHint" : "settings.plugins.signedHint", { name });
  };
  return (
    <View
      testID={props.testID}
      accessible
      focusable
      accessibilityLabel={label()}
      accessibilityDescription={hint()}
      tooltip={<TooltipBubble label={hint()} placement="top" />}
      class={`shrink-0 flex-row items-center gap-1 rounded-md px-1.5 py-0.5 focus-visible:outline-2 focus-visible:outline-ring ${
        official() ? "bg-official/10" : publisher() ? "bg-success/10" : "bg-muted"
      }`}
    >
      <Icon
        name={official() ? "badge-check" : publisher() ? "shield-check" : "info"}
        tone={official() ? "official" : publisher() ? "success" : "muted"}
        size={13}
      />
      <Text class={`text-[11px] font-medium ${
        official() ? "text-official" : publisher() ? "text-success" : "text-muted-foreground"
      }`}>{label()}</Text>
    </View>
  );
}
