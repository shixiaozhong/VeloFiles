import type { JSX, InputRef, StyleProp, TextProps, ViewStyle, TextStyle } from "nsh";
import type { ButtonProps as BaseButtonProps } from "nsh/base";
import type { IconName } from "./types";

type CompactKind = "choice" | "action" | "swatch" | "tile" | "segment";
type IconTone = "default" | "muted" | "primary" | "primary-foreground" | "destructive" | "folder" | "code" | "media" | "archive" | "success" | "official" | "warning" | "inverse";
type ButtonVariant = "primary" | "secondary" | "outline" | "ghost" | "danger";
type ButtonSize = "xs" | "sm" | "md";
type CompactButtonProps = Omit<BaseButtonProps, "style" | "activeStyle" | "hoverStyle" | "focusVisibleStyle"> & {
    kind?: CompactKind;
};
type TextVariant = "caption" | "detail" | "body" | "control" | "section" | "page" | "display" | "setting";

/** Stable properties of the host's themed controls. Render inside an extension view. */
export interface Controls {
  Badge(props: {
    label: string;
    tone?: "default" | "primary" | "success" | "warning" | "destructive" | "muted";
    class?: string;
  }): JSX.Element;
  Button(props: {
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
  }): JSX.Element;
  CompactButton(props: CompactButtonProps): JSX.Element;
  ContextMenu(props: {
    trigger: JSX.Element;
    open?: boolean;
    disabled?: boolean;
    onOpenChange?: (open: boolean) => void;
    class?: string;
    style?: StyleProp<ViewStyle>;
    children?: JSX.Element;
  }): JSX.Element;
  Dialog(props: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onClose?: () => void;
    title: string;
    heading?: JSX.Element;
    description?: string;
    width?: number;
    testID?: string;
    children?: JSX.Element;
    footer?: JSX.Element;
  }): JSX.Element;
  EmptyState(props: {
    icon: IconName;
    title: string;
    description?: string;
    action?: JSX.Element;
  }): JSX.Element;
  Field(props: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    error?: string | null;
    help?: string;
    placeholder?: string;
    masked?: boolean;
    selectTextOnFocus?: boolean;
    returnKeyType?: "next" | "done";
    onSubmit?: () => void;
    testID?: string;
    ref?: (input: InputRef) => void;
  }): JSX.Element;
  Icon(props: {
    name: IconName;
    size?: number;
    tone?: IconTone;
    class?: string;
  }): JSX.Element;
  IconButton(props: {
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
  }): JSX.Element;
  Input(props: {
    embedded?: boolean;
    value: string;
    onChange: (value: string) => void;
    onSubmit?: () => void;
    onFocus?: () => void;
    onBlur?: () => void;
    placeholder?: string;
    accessibilityLabel?: string;
    invalid?: boolean;
    autoFocus?: boolean;
    selectTextOnFocus?: boolean;
    multiline?: boolean;
    submitBehavior?: "submit" | "blurAndSubmit" | "newline";
    scrollbar?: boolean;
    returnKeyType?: "next" | "done" | "search";
    testID?: string;
    class?: string;
    ref?: (input: InputRef) => void;
  }): JSX.Element;
  MenuItem(props: {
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
  }): JSX.Element;
  MenuSeparator(): JSX.Element;
  OptionChip(props: {
    label: string;
    selected: boolean;
    icon?: IconName;
    a11y?: string;
    testID?: string;
    onPress: () => void;
  }): JSX.Element;
  RowCheckMark(props: {
    checked: boolean | "indeterminate";
  }): JSX.Element;
  SelectField<T extends string>(props: {
    testID?: string;
    width?: number | "fill";
    popupMinWidth?: number;
    compact?: boolean;
    /** Show a custom value on the closed trigger without renaming its menu item. */
    selectedLabel?: string;
    accessibilityLabel: string;
    value: T;
    options: readonly {
        id: T;
        label: () => string;
        icon?: IconName;
    }[];
    leading?: JSX.Element;
    onChange: (value: T) => void;
  }): JSX.Element;
  Separator(props: {
    vertical?: boolean;
    class?: string;
  }): JSX.Element;
  SettingCard(props: {
    testID?: string;
    title: string;
    description?: string;
    right?: JSX.Element;
    children?: JSX.Element;
  }): JSX.Element;
  SettingGroupRow(props: {
    icon: IconName;
    title: string;
    description?: string;
    note?: string | null;
    info?: string | null;
    last?: boolean;
    right?: JSX.Element;
  }): JSX.Element;
  Text(props: TextProps & {
    variant?: TextVariant;
  }): JSX.Element;
  TooltipBubble(props: {
    label: string;
    shortcut?: string;
    placement?: "top" | "bottom";
  }): () => JSX.Element;
  TruncatedText(props: {
    text: string;
    variant?: TextVariant;
    tooltipText?: string;
    maxLines?: number;
    knownWidth?: number;
    class?: string;
    style?: StyleProp<TextStyle>;
    disabled?: boolean;
  }): JSX.Element;
  Checkbox(props: ToggleProps): JSX.Element;
  Switch(props: ToggleProps): JSX.Element;
  Slider(props: {
    testID?: string; accessibilityLabel: string; value: number;
    min: number; max: number; step: number;
    onValueChange(value: number): void; onValueCommit(value: number): void;
  }): JSX.Element;
  SvgIcon(props: { icon: string; size: number; class?: string }): JSX.Element;
}
interface ToggleProps {
  class?: string;
  checked: boolean; onCheckedChange(value: boolean): void; testID?: string;
  accessibilityLabel: string; size?: "sm"; disabled?: boolean;
}

export interface Theme {
  card(): string;
  rgba(css: string): readonly number[];
  badgeStyle(tone?: "warning" | "success" | "destructive"): ViewStyle;
  checkedRow(checked: boolean): string;
  compactPress(): { activeStyle: ViewStyle; transition: ViewStyle };
  containerShape(): ViewStyle;
  focusRing(): ViewStyle;
  navigationStyle(): ViewStyle;
  panelStyle(kind: "card" | "popover" | "modal", statusEdge?: boolean): ViewStyle;
  rowFeedback(selected?: boolean): string;
  rowShape(): ViewStyle;
  segmentTrack(): ViewStyle;
}
