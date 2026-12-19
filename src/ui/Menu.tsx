import type { JSX, StyleProp, ViewStyle } from "nsh";
import { cleanup, Image, signal, View } from "nsh";
import {
  Button as BaseButton,
  ContextMenu as BaseContextMenu,
  Menu as BaseMenu,
  MenuItem as BaseMenuItem,
  MenuSeparator as BaseMenuSeparator,
  Submenu as BaseSubmenu,
} from "nsh/base";
import { t } from "../i18n";
import { TooltipBubble } from "./Button";
import { Icon, type IconName, type IconTone } from "./Icon";
import { MOTION_CLASSES } from "./motion";
import { Text } from "./Text";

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

interface OpenContextMenuEntry {
  isOpen: () => boolean;
  close: () => void;
}
const openContextMenuEntries = new Set<OpenContextMenuEntry>();
let sawPrimaryPress = false;
let primaryPressResetTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Records a primary pointer press (left-click / touch) from the window root so open
 * `ContextMenu` popups (`closeOnPressOutside={false}`) close on primary press-outside
 * while letting secondary right-clicks reopen or reposition menus in one click.
 */
export function notePrimaryPointerPress() {
  sawPrimaryPress = true;
  if (primaryPressResetTimer !== null) clearTimeout(primaryPressResetTimer);
  primaryPressResetTimer = setTimeout(() => {
    primaryPressResetTimer = null;
    sawPrimaryPress = false;
  }, 50);
}

/** Returns true when any tracked `ContextMenu` popup is currently open. */
export function hasOpenContextMenu(): boolean {
  for (const entry of openContextMenuEntries) {
    if (entry.isOpen()) return true;
  }
  return false;
}

/** Closes any open `ContextMenu` (e.g. when right-clicking a surface with no context menu). */
export function dismissOpenContextMenus() {
  for (const entry of Array.from(openContextMenuEntries)) {
    entry.close();
  }
}

export function ContextMenu(props: {
  trigger: JSX.Element;
  open?: boolean;
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
  class?: string;
  style?: StyleProp<ViewStyle>;
  children?: JSX.Element;
}) {
  const internalOpen = signal(false);
  const isControlled = () => props.open !== undefined;
  const effectiveOpen = () => (isControlled() ? Boolean(props.open) : internalOpen());
  const setOpen = (next: boolean) => {
    if (!isControlled()) {
      internalOpen.set(next);
    }
    props.onOpenChange?.(next);
  };
  const entry: OpenContextMenuEntry = {
    isOpen: effectiveOpen,
    close: () => {
      if (effectiveOpen()) {
        setOpen(false);
      }
    },
  };
  openContextMenuEntries.add(entry);
  cleanup(() => {
    openContextMenuEntries.delete(entry);
  });

  return (
    <BaseContextMenu
      open={effectiveOpen()}
      disabled={props.disabled}
      closeOnPressOutside={false}
      onOpenChange={(e) => setOpen(e.open)}
      onCancel={() => {
        if (!effectiveOpen()) return;
        if (sawPrimaryPress) {
          sawPrimaryPress = false;
          if (primaryPressResetTimer !== null) {
            clearTimeout(primaryPressResetTimer);
            primaryPressResetTimer = null;
          }
          setOpen(false);
        }
      }}
      offset={4}
      class={props.class}
      style={props.style}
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

/** Compact horizontal row of high-frequency icon actions at the top of a context menu. */
export function MenuQuickBar(props: { children?: JSX.Element }) {
  return (
    <View class="flex-row items-center justify-between gap-0.5 px-1 py-0.5">
      {props.children}
    </View>
  );
}

/** Single icon button inside `MenuQuickBar`; uses `BaseMenuItem` so activation closes the menu. */
export function MenuQuickAction(props: {
  label: string;
  icon: IconName;
  shortcut?: string;
  disabled?: boolean;
  destructive?: boolean;
  active?: boolean;
  onSelect?: () => void;
}) {
  const tone = (): IconTone =>
    props.destructive ? "destructive" : props.active ? "primary" : "default";

  return (
    <BaseMenuItem
      disabled={props.disabled}
      destructive={props.destructive}
      accessibilityLabel={props.label}
      tooltip={<TooltipBubble label={props.label} shortcut={props.shortcut} />}
      onSelect={props.onSelect}
      class={`size-7 items-center justify-center rounded-(--radius) hover:bg-muted focus:bg-muted active:bg-accent disabled:opacity-35 ${
        props.active ? "bg-accent/70" : ""
      } ${MOTION_CLASSES.hoverWash}`}
    >
      <Icon name={props.icon} size={14} tone={tone()} />
    </BaseMenuItem>
  );
}

export function MenuItem(props: {
  label: string;
  icon?: IconName;
  iconUri?: string;
  dotColor?: string;
  shortcut?: string;
  checked?: boolean;
  disabled?: boolean;
  destructive?: boolean;
  class?: string;
  onSelect?: () => void;
}) {
  const iconTone = (): IconTone => (props.destructive ? "destructive" : "muted");
  const hasLeadingIcon = () => Boolean(props.iconUri || props.icon);

  return (
    <BaseMenuItem
      checked={props.checked}
      disabled={props.disabled}
      destructive={props.destructive}
      accessibilityLabel={props.label}
      onSelect={props.onSelect}
      class={`flex-row items-center gap-2 rounded-(--radius) px-2.5 py-1 hover:bg-muted focus:bg-muted active:bg-accent disabled:opacity-40 ${MOTION_CLASSES.hoverWash} ${props.class ?? ""}`}
    >
      <View class="w-4 items-center justify-center">
        <If
          when={props.checked !== undefined && !hasLeadingIcon()}
          else={
            <If
              when={props.iconUri}
              else={
                <If when={props.icon}>
                  {(name) => <Icon name={name()} size={14} tone={iconTone()} />}
                </If>
              }
            >
              {(uri) => (
                <Image
                  src={uri()}
                  accessibilityElementsHidden
                  class="object-contain"
                  style={{ width: 14, height: 14 }}
                />
              )}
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
        class={`flex-1 truncate text-[13px] ${props.destructive ? "text-destructive" : "text-popover-foreground"}`}
      >
        {props.label}
      </Text>
      <If when={props.shortcut}>
        {(sc) => <Text class="text-xs text-muted-foreground">{sc()}</Text>}
      </If>
      <If when={props.checked !== undefined && hasLeadingIcon()}>
        <View class="w-4 shrink-0 items-center justify-center">
          <If when={props.checked}>
            <Icon name="check" size={14} tone="primary" />
          </If>
        </View>
      </If>
    </BaseMenuItem>
  );
}

export function MenuSub(props: {
  label: string;
  icon?: IconName;
  iconUri?: string;
  disabled?: boolean;
  /** When true, opens only on explicit click/key activation (`triggerPress`), never on pointer hover. */
  clickOnly?: boolean;
  class?: string;
  /** Fired when the pointer hovers the submenu trigger (useful for prefetching `clickOnly` submenus). */
  onHoverTrigger?: () => void;
  onOpenChange?: (open: boolean) => void;
  children?: JSX.Element;
}) {
  const subOpen = signal(false);

  return (
    <BaseSubmenu
      open={props.clickOnly ? subOpen() : undefined}
      disabled={props.disabled}
      offset={4}
      class={props.class}
      onOpenChange={(e) => {
        if (props.clickOnly) {
          if (e.open && e.reason === "hover") {
            props.onHoverTrigger?.();
            return;
          }
          subOpen.set(e.open);
        }
        props.onOpenChange?.(e.open);
      }}
      trigger={
        <View
          onMouseEnter={() => props.onHoverTrigger?.()}
          class={`flex-row items-center gap-2 rounded-(--radius) px-2.5 py-1 hover:bg-muted focus:bg-muted active:bg-accent ${MOTION_CLASSES.hoverWash}`}
        >
          <View class="w-4 items-center justify-center">
            <If
              when={props.iconUri}
              else={
                <If when={props.icon}>
                  {(name) => <Icon name={name()} size={14} tone="muted" />}
                </If>
              }
            >
              {(uri) => (
                <Image
                  src={uri()}
                  accessibilityElementsHidden
                  class="object-contain"
                  style={{ width: 14, height: 14 }}
                />
              )}
            </If>
          </View>
          <Text class="flex-1 truncate text-[13px] text-popover-foreground">{props.label}</Text>
          <Icon name="chevron-right" size={13} tone="muted" />
        </View>
      }
    >
      {props.children}
    </BaseSubmenu>
  );
}

/** Wraps a `MenuItem` or `MenuSub` alongside a sibling pin/unpin button without nested click bubbling. */
export function MenuPinnableRow(props: {
  pinned: boolean;
  label: string;
  onTogglePin: () => void;
  children?: JSX.Element;
}) {
  return (
    <View class="flex-row items-center gap-0.5">
      <View class="flex-1 min-w-0">{props.children}</View>
      <BaseButton
        accessibilityLabel={
          props.pinned
            ? t("shellMenu.unpinNamed", { label: props.label })
            : t("shellMenu.pinNamedToMain", { label: props.label })
        }
        tooltip={
          <TooltipBubble
            label={props.pinned ? t("shellMenu.unpinFromMain") : t("shellMenu.pinToMain")}
          />
        }
        onPress={props.onTogglePin}
        class={`size-6 shrink-0 items-center justify-center rounded-(--radius) hover:bg-muted active:bg-accent ${MOTION_CLASSES.hoverWash}`}
      >
        <Icon
          name={props.pinned ? "pin-off" : "pin"}
          size={12}
          tone={props.pinned ? "primary" : "muted"}
        />
      </BaseButton>
    </View>
  );
}

export function MenuSeparator() {
  return <BaseMenuSeparator class="my-0.5 h-px bg-border" />;
}
