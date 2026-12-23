import { View } from "nsh";
import { Text } from "../../ui";

export function PluginBetaBadge(props: { beta?: boolean }) {
  return (
    <If when={props.beta === true}>
      <View class="shrink-0 rounded-sm bg-warning/15 px-1">
        <Text class="text-[10px] font-medium text-warning">Beta</Text>
      </View>
    </If>
  );
}
