import type { JSX } from "nsh";
import { Toggle as BaseToggle, ToggleGroup as BaseToggleGroup } from "shadcn-nsh/toggle";
import { TooltipBubble } from "./Button";
import { Icon, type IconName } from "./Icon";

export function ToggleGroup(props: {
  children?: JSX.Element;
  class?: string;
}) {
  return (
    <BaseToggleGroup
      class={`flex-row items-center border p-0.5 ${props.class ?? ""}`}
    >
      {props.children}
    </BaseToggleGroup>
  );
}

export function ToggleIcon(props: {
  icon: IconName;
  pressed: boolean;
  accessibilityLabel: string;
  tooltip?: string;
  onChange: (pressed: boolean) => void;
}) {
  return (
    <BaseToggle
      pressed={props.pressed}
      accessibilityLabel={props.accessibilityLabel}
      onPressedChange={(pressed) => props.onChange(pressed)}
      tooltip={<TooltipBubble label={props.tooltip ?? props.accessibilityLabel} />}
      size="sm"
      variant="tinted"
    >
      <Icon name={props.icon} size={14} tone={props.pressed ? "primary" : "muted"} />
    </BaseToggle>
  );
}
