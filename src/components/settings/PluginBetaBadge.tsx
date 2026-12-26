import { badgeStyle, focusRing } from "../../ui/chrome";
import { View } from "nsh";
import { t } from "../../i18n";
import { Text, TooltipBubble } from "../../ui";

export function PluginBetaBadge(props: { beta?: boolean }) {
  const hint = () => t("settings.plugins.betaHint");
  return (
    <If when={props.beta === true}>
      <View
        accessible
        focusable
        accessibilityLabel="Beta"
        accessibilityDescription={hint()}
        tooltip={<TooltipBubble label={hint()} placement="top" />}
        style={badgeStyle("warning")}
        focusVisibleStyle={focusRing()}
        class="shrink-0 px-1"
      >
        <Text variant="caption" class="font-medium text-warning">Beta</Text>
      </View>
    </If>
  );
}
