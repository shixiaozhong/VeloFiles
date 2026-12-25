import { Button as BaseButton } from "nsh/base";
import { MOTION_CLASSES } from "./motion";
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
      style={{ maxWidth: props.maxTextWidth + 18 }}
      class={`h-6 min-w-0 flex-row items-center overflow-hidden rounded-full px-2 focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash} ${
        props.dropHovered
          ? "bg-primary/15 outline-1 outline-primary"
          : "hover:bg-muted active:bg-accent"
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
