// Drop-in reactive Text wrapper that honors the user's global UI font size and CJK fallback stack.
import type { StyleProp, TextProps, TextStyle } from "nsh";
import { Text as NativeText } from "nsh";
import {
  resolveCustomFontFallback,
  resolveScaledTextStyle,
  uiFontFamily,
  uiFontSizeDelta,
} from "./typography";

const DEFAULT_TEXT_STYLE: TextStyle = { fontStyle: "normal", writingDirection: "ltr" };
const DEFAULT_ITALIC_STYLE: TextStyle = { writingDirection: "ltr" };

export function Text(props: TextProps) {
  const mergedStyle = (): StyleProp<TextStyle> => {
    const delta = uiFontSizeDelta();
    const customStack = resolveCustomFontFallback(uiFontFamily());
    const wantsItalic = /\bitalic\b/.test(props.class ?? "");
    const scaled = delta !== 0 ? resolveScaledTextStyle(props.class, delta) : undefined;
    const baseDefaults = wantsItalic ? DEFAULT_ITALIC_STYLE : DEFAULT_TEXT_STYLE;

    if (!scaled && !customStack) {
      if (!props.style) return baseDefaults;
      return Array.isArray(props.style)
        ? [baseDefaults, ...props.style]
        : [baseDefaults, props.style];
    }

    const baseOverride: TextStyle = {
      ...baseDefaults,
      ...(scaled ?? {}),
      ...(customStack ? { fontFamily: customStack } : {}),
    };
    if (!props.style) return baseOverride;
    return Array.isArray(props.style) ? [baseOverride, ...props.style] : [baseOverride, props.style];
  };

  return (
    <NativeText
      ref={props.ref}
      testID={props.testID}
      role={props.role}
      class={props.class}
      style={mergedStyle()}
      tooltip={props.tooltip}
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      onLayout={props.onLayout}
      onTextLayout={props.onTextLayout}
    >
      {props.children}
    </NativeText>
  );
}
