import { Button as BaseButton } from "nsh/base";
import { dropFeedback, focusRing, rowFeedback, rowShape } from "./chrome";
import { TruncatedText } from "./Primitives";

export function BreadcrumbButton(props: {
  label: string;
  accessibilityLabel: string;
  maxTextWidth: number;
  dropHovered: boolean;
  onPress: () => void;
}) {
  return (
    <BaseButton
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      style={{ ...rowShape(), maxWidth: props.maxTextWidth + 18 }}
      focusVisibleStyle={focusRing()}
      class={`h-6 min-w-0 flex-row items-center overflow-hidden px-2 ${
        props.dropHovered
          ? `outline-1 -outline-offset-1 outline-primary ${dropFeedback()}`
          : rowFeedback()
      }`}
    >
      <TruncatedText
        text={props.label}
        knownWidth={props.maxTextWidth}
        style={{ maxWidth: props.maxTextWidth }}
        class="min-w-0 truncate text-xs font-medium text-foreground"
      />
    </BaseButton>
  );
}
