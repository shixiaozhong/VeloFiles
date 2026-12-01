import type { JSX } from "nsh";
import { Toggle as BaseToggle, ToggleGroup as BaseToggleGroup } from "nsh/base";
import { TooltipBubble } from "./Button";
import { Icon, type IconName } from "./Icon";
import { MOTION_CLASSES } from "./motion";

export function ToggleGroup(props: {
  children?: JSX.Element;
  class?: string;
}) {
  return (
    <BaseToggleGroup
      class={`flex-row items-center rounded-(--radius) border border-border bg-secondary p-0.5 ${props.class ?? ""}`}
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
      onChange={({ pressed }) => props.onChange(pressed)}
      tooltip={<TooltipBubble label={props.tooltip ?? props.accessibilityLabel} />}
      class={`size-6 items-center justify-center rounded-sm hover:bg-muted aria-pressed:bg-card aria-pressed:shadow-xs focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
    >
      <Icon name={props.icon} size={14} tone={props.pressed ? "primary" : "muted"} />
    </BaseToggle>
  );
}
