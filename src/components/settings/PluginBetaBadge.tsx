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
        class="shrink-0 rounded-sm bg-warning/15 px-1 focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Text class="text-[10px] font-medium text-warning">Beta</Text>
      </View>
    </If>
  );
}
