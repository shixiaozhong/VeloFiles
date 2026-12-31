import type { JSX } from "nsh";
import { split, View } from "nsh";
import { Button as BaseButton, type ButtonProps as BaseButtonProps } from "nsh/base";
import { choiceHover, choicePress, choiceStyle, focusRing, type CompactKind } from "./chrome";
import { buttonLook, Button as ThemedButton, IconButton as ThemedIconButton } from "shadcn-nsh/button";
import { tooltipBubble } from "shadcn-nsh/tooltip";
import { Icon, type IconName, type IconTone } from "./Icon";
import { control } from "shadcn-nsh/theme";
import { Text } from "./Text";

export type ButtonVariant = "primary" | "secondary" | "outline" | "ghost" | "danger";
export type ButtonSize = "xs" | "sm" | "md";

const VARIANT_TEXT: Record<ButtonVariant, string> = {
  primary: "text-primary-foreground",
  secondary: "text-secondary-foreground",
  outline: "text-foreground",
  ghost: "text-foreground",
  danger: "text-destructive",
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
  return () => tooltipBubble(props.label, {
    shortcut: props.shortcut, side: props.placement ?? "bottom", sideOffset: 6,
  });
}

const VARIANTS = {
  primary: "default", secondary: "secondary", danger: "destructive", outline: "outline", ghost: "ghost",
} as const;

// Use the same state recipe as a library button. The compact toolbar owns
// padding, gap, height and the hit target, even when a preset is touch-sized.
function compactLook(variant: () => ButtonVariant, disabled: () => boolean | undefined) {
  const look = buttonLook(() => VARIANTS[variant()], { size: "sm", disabled });
  return {
    get class() { return look.class; },
    get style() {
      const { minHeight, paddingHorizontal, gap, ...paint } = look.style;
      return paint;
    },
    get hoverStyle() { return look.hoverStyle; },
    get activeStyle() { return look.activeStyle; },
    get focusVisibleStyle() { return look.focusVisibleStyle; },
    get selectedStyle() { return control("button").tinted.style; },
  };
}

type CompactButtonProps = Omit<BaseButtonProps,
  "style" | "activeStyle" | "hoverStyle" | "focusVisibleStyle"
> & { kind?: CompactKind };

export function CompactButton(props: CompactButtonProps) {
  const [, rest] = split(props, ["kind", "children"]);
  const outlined = () => !props.selected && (props.kind ?? "choice") === "choice";
  return (
    <BaseButton
      {...rest}
      style={choiceStyle(!!props.selected, props.kind, !!props.disabled)}
      hoverStyle={props.disabled ? undefined : choiceHover(outlined())}
      activeStyle={props.disabled ? undefined : choicePress(outlined())}
      focusVisibleStyle={focusRing()}
    >
      {props.children}
    </BaseButton>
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
  /** Block repeat presses without fading the progress label. */
  busy?: boolean;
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
  const disabled = () => !!props.busy || !!props.disabled;
  // The theme replaces a disabled primary fill with a neutral surface.
  const neutral = () => disabled() && variant() === "primary";
  const labelClass = () => neutral() ? "text-foreground" : VARIANT_TEXT[variant()];
  const iconTone = (): IconTone =>
    props.iconTone ?? (variant() === "danger" ? "destructive" : variant() === "primary" && !neutral() ? "primary-foreground" : "default");

  const look = compactLook(variant, disabled);
  // Keep selected semantics and the 24pt hit targets used in dense file chrome.
  return (
    <If when={props.selected !== undefined || size() === "xs"} else={
      <ThemedButton
        variant={VARIANTS[variant()]}
        size={size() === "md" ? "md" : "sm"}
        class={props.class}
        disabled={disabled()}
        disabledStyle={props.busy ? { opacity: 1 } : undefined}
        testID={props.testID}
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        onPress={props.onPress}
        tooltip={props.tooltip ? <TooltipBubble label={props.tooltip} shortcut={props.shortcut} /> : undefined}
      >
        <If when={props.icon}>
          {(name) => <Icon name={name()} size={SIZE_ICON[size()]} tone={iconTone()} />}
        </If>
        <If when={props.label}>
          {(label) => <Text variant="control" class={`min-w-0 truncate ${labelClass()}`}>{label()}</Text>}
        </If>
        {props.children}
        <If when={props.trailingIcon}>
          {(name) => <Icon name={name()} size={SIZE_ICON[size()] - 2} tone={iconTone()} />}
        </If>
      </ThemedButton>
    }>
      <BaseButton
        style={look.style}
        hoverStyle={look.hoverStyle}
        activeStyle={look.activeStyle}
        focusVisibleStyle={look.focusVisibleStyle}
        selectedStyle={look.selectedStyle}
        disabled={disabled()}
        busy={props.busy}
        disabledStyle={props.busy ? { opacity: 1 } : undefined}
        selected={props.selected}
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        testID={props.testID}
        onPress={props.onPress}
        tooltip={props.tooltip ? <TooltipBubble label={props.tooltip} shortcut={props.shortcut} /> : undefined}
        class={`flex-row items-center justify-center ${look.class} ${SIZE_BOX[size()]} ${props.class ?? ""}`}
      >
        <If when={props.icon}>
          {(name) => <Icon name={name()} size={SIZE_ICON[size()]} tone={iconTone()} />}
        </If>
        <If when={props.label}>
          {(text) => <Text variant="control" class={`min-w-0 truncate ${labelClass()}`}>{text()}</Text>}
        </If>
        {props.children}
        <If when={props.trailingIcon}>
          {(name) => (
            <Icon
              name={name()}
              size={SIZE_ICON[size()] - 2}
              tone={variant() === "primary" || variant() === "danger" ? iconTone() : "muted"}
            />
          )}
        </If>
      </BaseButton>
    </If>
  );
}

export function IconButton(props: {
  icon: IconName;
  iconTone?: IconTone;
  accessibilityLabel: string;
  tooltip?: string | false;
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
    props.iconTone ?? (variant() === "danger" ? "destructive" : variant() === "primary" ? "primary-foreground" : "default");

  const look = compactLook(variant, () => props.disabled);
  const tooltip = () => {
    const label = props.tooltip ?? props.accessibilityLabel;
    return label === false ? undefined : <TooltipBubble label={label} shortcut={props.shortcut} />;
  };
  // Keep selected semantics and the 24pt hit targets used in dense file chrome.
  return (
    <If when={props.selected !== undefined || size() === "xs" || variant() === "primary"} else={
      <ThemedIconButton
        variant={variant() === "danger" ? "destructive" : variant() === "outline" ? "outline" : variant() === "secondary" ? "secondary" : "ghost"}
        size={size() === "md" ? "md" : "sm"}
        disabled={props.disabled}
        accessibilityLabel={props.accessibilityLabel}
        testID={props.testID}
        onPress={props.onPress}
        class={props.class}
        tooltip={tooltip()}
      >
        <Icon name={props.icon} size={SIZE_ICON[size()] + 1} tone={iconTone()} />
      </ThemedIconButton>
    }>
      <BaseButton
        style={look.style}
        hoverStyle={look.hoverStyle}
        activeStyle={look.activeStyle}
        focusVisibleStyle={look.focusVisibleStyle}
        selectedStyle={look.selectedStyle}
        disabled={props.disabled}
        selected={props.selected}
        accessibilityLabel={props.accessibilityLabel}
        testID={props.testID}
        onPress={props.onPress}
        tooltip={tooltip()}
        class={`items-center justify-center ${look.class} ${ICON_SIZE_BOX[size()]} ${props.class ?? ""}`}
      >
        <View class="items-center justify-center">
          <Icon name={props.icon} size={SIZE_ICON[size()] + 1} tone={iconTone()} />
        </View>
      </BaseButton>
    </If>
  );
}
