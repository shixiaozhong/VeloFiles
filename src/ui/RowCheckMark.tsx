import { View } from "nsh";
import { control, rounded } from "shadcn-nsh/theme";
import { Icon } from "./Icon";

// A decorative indicator inside an already interactive row. Keep one tab stop
// and one press handler, including for the partially selected health filter.
export function RowCheckMark(props: { checked: boolean | "indeterminate" }) {
  const markStyle = () => {
    const choice = control("choice");
    return {
      ...rounded(Math.min(8, choice.corner)),
      backgroundColor: choice.face ?? "transparent",
      borderColor: choice.edge.color ?? "transparent",
      borderWidth: choice.edge.width,
      boxShadow: choice.shadow,
      ...(props.checked ? choice.checkedStyle : {}),
    };
  };
  return (
    <View
      accessibilityElementsHidden
      class="size-4 shrink-0 items-center justify-center"
      style={markStyle()}
    >
      <If when={props.checked}>
        <Icon name={props.checked === "indeterminate" ? "minus" : "check"} size={11} tone="primary-foreground" />
      </If>
    </View>
  );
}
