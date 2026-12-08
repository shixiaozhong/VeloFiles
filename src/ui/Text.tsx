// Drop-in reactive Text wrapper that honors the user's global UI font size and CJK fallback stack.
import type { StyleProp, TextProps, TextStyle } from "nsh";
import { Text as NativeText } from "nsh";
import {
  resolveCustomFontFallback,
  resolveScaledTextStyle,
  uiFontFamily,
  uiFontSizeDelta,
} from "./typography";

const NORMAL_FONT_STYLE: TextStyle = { fontStyle: "normal" };

export function Text(props: TextProps) {
  const mergedStyle = (): StyleProp<TextStyle> => {
    const delta = uiFontSizeDelta();
    const customStack = resolveCustomFontFallback(uiFontFamily());
    const wantsItalic = /\bitalic\b/.test(props.class ?? "");
    const scaled = delta !== 0 ? resolveScaledTextStyle(props.class, delta) : undefined;

    if (!scaled && !customStack) {
      if (wantsItalic) return props.style;
      if (!props.style) return NORMAL_FONT_STYLE;
      return Array.isArray(props.style)
        ? [NORMAL_FONT_STYLE, ...props.style]
        : [NORMAL_FONT_STYLE, props.style];
    }

    const baseOverride: TextStyle = {
      ...(wantsItalic ? {} : NORMAL_FONT_STYLE),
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
