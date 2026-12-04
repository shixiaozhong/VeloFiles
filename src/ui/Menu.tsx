import type { JSX } from "nsh";
import { Text, View } from "nsh";
import {
  ContextMenu as BaseContextMenu,
  Menu as BaseMenu,
  MenuItem as BaseMenuItem,
  MenuSeparator as BaseMenuSeparator,
  Submenu as BaseSubmenu,
} from "nsh/base";
import { Icon, type IconName, type IconTone } from "./Icon";
import { MOTION_CLASSES } from "./motion";

export function Menu(props: {
  trigger: JSX.Element;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  align?: "start" | "center" | "end";
  placement?: "top" | "bottom" | "left" | "right";
  children?: JSX.Element;
}) {
  return (
    <BaseMenu
      open={props.open}
      onOpenChange={(e) => props.onOpenChange?.(e.open)}
      align={props.align ?? "start"}
      placement={props.placement ?? "bottom"}
      offset={4}
      popupClass={MOTION_CLASSES.popupSurface}
      popupStartingClass={MOTION_CLASSES.popupStarting}
      popupEndingClass={MOTION_CLASSES.popupEnding}
      backdropClass="bg-black/30"
      trigger={props.trigger}
    >
      {props.children}
    </BaseMenu>
  );
}

export function ContextMenu(props: {
  trigger: JSX.Element;
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
  class?: string;
  children?: JSX.Element;
}) {
  return (
    <BaseContextMenu
      disabled={props.disabled}
      onOpenChange={(e) => props.onOpenChange?.(e.open)}
      offset={4}
      class={props.class}
      popupClass={MOTION_CLASSES.popupSurface}
      popupStartingClass={MOTION_CLASSES.popupStarting}
      popupEndingClass={MOTION_CLASSES.popupEnding}
      backdropClass="bg-black/30"
      trigger={props.trigger}
    >
      {props.children}
    </BaseContextMenu>
  );
}

export function MenuItem(props: {
  label: string;
  icon?: IconName;
  dotColor?: string;
  shortcut?: string;
  checked?: boolean;
  disabled?: boolean;
  destructive?: boolean;
  onSelect?: () => void;
}) {
  const iconTone = (): IconTone => (props.destructive ? "destructive" : "muted");

  return (
    <BaseMenuItem
      checked={props.checked}
      disabled={props.disabled}
      accessibilityLabel={props.label}
      onSelect={props.onSelect}
      class={`flex-row items-center gap-2 rounded-(--radius) px-2.5 py-1.5 hover:bg-muted focus:bg-muted active:bg-accent disabled:opacity-40 ${MOTION_CLASSES.hoverWash}`}
    >
      <View class="w-4 items-center justify-center">
        <If
          when={props.checked !== undefined}
          else={
            <If when={props.icon}>
              {(name) => <Icon name={name()} size={14} tone={iconTone()} />}
            </If>
          }
        >
          <If when={props.checked}>
            <Icon name="check" size={14} tone="primary" />
          </If>
        </If>
      </View>
      <If when={props.dotColor}>
        {(hex) => (
          <View
            style={{ backgroundColor: hex() }}
            class="size-2.5 shrink-0 rounded-full"
          />
        )}
      </If>
      <Text
        class={`flex-1 text-sm ${props.destructive ? "text-destructive" : "text-popover-foreground"}`}
      >
        {props.label}
      </Text>
      <If when={props.shortcut}>
        {(sc) => <Text class="text-xs text-muted-foreground">{sc()}</Text>}
      </If>
    </BaseMenuItem>
  );
}

export function MenuSub(props: {
  label: string;
  icon?: IconName;
  disabled?: boolean;
  children?: JSX.Element;
}) {
  return (
    <BaseSubmenu
      disabled={props.disabled}
      offset={4}
      trigger={
        <View
          class={`flex-row items-center gap-2 rounded-(--radius) px-2.5 py-1.5 hover:bg-muted focus:bg-muted active:bg-accent ${MOTION_CLASSES.hoverWash}`}
        >
          <View class="w-4 items-center justify-center">
            <If when={props.icon}>
              {(name) => <Icon name={name()} size={14} tone="muted" />}
            </If>
          </View>
          <Text class="flex-1 text-sm text-popover-foreground">{props.label}</Text>
          <Icon name="chevron-right" size={13} tone="muted" />
        </View>
      }
    >
      {props.children}
    </BaseSubmenu>
  );
}

export function MenuSeparator() {
  return <BaseMenuSeparator class="my-1 h-px bg-border" />;
}
