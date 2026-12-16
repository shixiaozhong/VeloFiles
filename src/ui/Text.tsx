// Drop-in reactive Text wrapper that preserves LTR writing direction and CJK fallback stack.
// Global font sizing is handled natively across all components via NSH `setFontScale()`.
import type { StyleProp, TextProps, TextStyle } from "nsh";
import { Text as NativeText } from "nsh";
import { resolveCustomFontFallback, uiFontFamily } from "./typography";

const DEFAULT_TEXT_STYLE: TextStyle = { fontStyle: "normal", writingDirection: "ltr" };
const DEFAULT_ITALIC_STYLE: TextStyle = { writingDirection: "ltr" };

export function Text(props: TextProps) {
  const mergedStyle = (): StyleProp<TextStyle> => {
    const customStack = resolveCustomFontFallback(uiFontFamily());
    const wantsItalic = /\bitalic\b/.test(props.class ?? "");
    const baseDefaults = wantsItalic ? DEFAULT_ITALIC_STYLE : DEFAULT_TEXT_STYLE;

    if (!customStack) {
      if (!props.style) return baseDefaults;
      return Array.isArray(props.style)
        ? [baseDefaults, ...props.style]
        : [baseDefaults, props.style];
    }

    const baseOverride: TextStyle = {
      ...baseDefaults,
      fontFamily: customStack,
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
