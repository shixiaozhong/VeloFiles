import type { JSX } from "nsh";
import { View } from "nsh";
import { Button as BaseButton, Tooltip } from "nsh/base";
import { Icon, type IconName, type IconTone } from "./Icon";
import { MOTION_CLASSES } from "./motion";
import { Text } from "./Text";

export type ButtonVariant = "primary" | "secondary" | "outline" | "ghost" | "danger";
export type ButtonSize = "xs" | "sm" | "md";

const VARIANT_BOX: Record<ButtonVariant, string> = {
  primary: "bg-primary hover:bg-primary/90 active:bg-primary/80",
  secondary: "bg-secondary/80 hover:bg-muted/85 active:bg-accent/85",
  outline: "border border-border/80 bg-card/65 hover:bg-muted/80 active:bg-accent/85",
  ghost: "bg-transparent hover:bg-muted/75 active:bg-accent/80 selected:bg-accent/75",
  danger: "bg-destructive hover:bg-destructive/90 active:bg-destructive/80",
};

const VARIANT_TEXT: Record<ButtonVariant, string> = {
  primary: "text-primary-foreground",
  secondary: "text-secondary-foreground",
  outline: "text-foreground",
  ghost: "text-foreground",
  danger: "text-primary-foreground",
};

const SIZE_BOX: Record<ButtonSize, string> = {
  xs: "h-6 px-2 gap-1",
  sm: "h-7 px-2.5 gap-1.5",
  md: "h-8 px-3 gap-2",
};

const ICON_SIZE_BOX: Record<ButtonSize, string> = {
  xs: "size-6",
  sm: "size-7",
  md: "size-8",
};

const SIZE_TEXT: Record<ButtonSize, string> = {
  xs: "text-xs",
  sm: "text-xs",
  md: "text-sm",
};

const SIZE_ICON: Record<ButtonSize, number> = {
  xs: 13,
  sm: 14,
  md: 15,
};

export function TooltipBubble(props: {
  label: string;
  shortcut?: string;
  placement?: "top" | "bottom";
}) {
  return (
    <Tooltip
      placement={props.placement ?? "bottom"}
      offset={6}
      class="max-w-96 flex-row items-center gap-2 rounded-(--radius) border border-border bg-popover px-2.5 py-1 shadow-md"
      startingClass="opacity-0 scale-95"
      endingClass="opacity-0 scale-95"
    >
      <Text class="shrink text-xs text-popover-foreground">{props.label}</Text>
      <If when={props.shortcut}>
        {(sc) => <Text class="text-xs text-muted-foreground">{sc()}</Text>}
      </If>
    </Tooltip>
  );
}

export function Button(props: {
  label?: string;
  icon?: IconName;
  iconTone?: IconTone;
  trailingIcon?: IconName;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  selected?: boolean;
  tooltip?: string;
  shortcut?: string;
  accessibilityLabel?: string;
  testID?: string;
  class?: string;
  onPress?: () => void;
  children?: JSX.Element;
}) {
  const variant = () => props.variant ?? "ghost";
  const size = () => props.size ?? "sm";
  const iconTone = (): IconTone =>
    props.iconTone ?? (variant() === "primary" || variant() === "danger" ? "primary-foreground" : "default");

  return (
    <BaseButton
      disabled={props.disabled}
      selected={props.selected}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      testID={props.testID}
      onPress={props.onPress}
      tooltip={props.tooltip ? <TooltipBubble label={props.tooltip} shortcut={props.shortcut} /> : undefined}
      class={`flex-row items-center justify-center rounded-(--radius) focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-40 ${VARIANT_BOX[variant()]} ${SIZE_BOX[size()]} ${MOTION_CLASSES.buttonPress} ${props.class ?? ""}`}
    >
      <If when={props.icon}>
        {(name) => <Icon name={name()} size={SIZE_ICON[size()]} tone={iconTone()} />}
      </If>
      <If when={props.label}>
        {(text) => <Text class={`min-w-0 truncate font-medium ${SIZE_TEXT[size()]} ${VARIANT_TEXT[variant()]}`}>{text()}</Text>}
      </If>
      {props.children}
      <If when={props.trailingIcon}>
        {(name) => (
          <Icon
            name={name()}
            size={SIZE_ICON[size()] - 2}
            tone={
              variant() === "primary" || variant() === "danger"
                ? "primary-foreground"
                : "muted"
            }
          />
        )}
      </If>
    </BaseButton>
  );
}

export function IconButton(props: {
  icon: IconName;
  iconTone?: IconTone;
  accessibilityLabel: string;
  tooltip?: string;
  shortcut?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  selected?: boolean;
  testID?: string;
  class?: string;
  onPress?: () => void;
}) {
  const variant = () => props.variant ?? "ghost";
  const size = () => props.size ?? "sm";
  const iconTone = (): IconTone =>
    props.iconTone ?? (variant() === "primary" || variant() === "danger" ? "primary-foreground" : "default");

  return (
    <BaseButton
      disabled={props.disabled}
      selected={props.selected}
      accessibilityLabel={props.accessibilityLabel}
      testID={props.testID}
      onPress={props.onPress}
      tooltip={
        <TooltipBubble label={props.tooltip ?? props.accessibilityLabel} shortcut={props.shortcut} />
      }
      class={`items-center justify-center rounded-(--radius) focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-35 ${VARIANT_BOX[variant()]} ${ICON_SIZE_BOX[size()]} ${MOTION_CLASSES.iconButtonPress} ${props.class ?? ""}`}
    >
      <View class="items-center justify-center">
        <Icon name={props.icon} size={SIZE_ICON[size()] + 1} tone={iconTone()} />
      </View>
    </BaseButton>
  );
}
