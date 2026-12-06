// Drop-in reactive Text wrapper that honors the user's global UI font size and CJK fallback stack.
import type { StyleProp, TextProps, TextStyle } from "nsh";
import { Text as NativeText } from "nsh";
import {
  resolveCustomFontFallback,
  resolveScaledTextStyle,
  uiFontFamily,
  uiFontSizeDelta,
} from "./typography";

export function Text(props: TextProps) {
  const mergedStyle = (): StyleProp<TextStyle> => {
    const delta = uiFontSizeDelta();
    const customStack = resolveCustomFontFallback(uiFontFamily());
    if (delta === 0 && !customStack) return props.style;
    const scaled = delta !== 0 ? resolveScaledTextStyle(props.class, delta) : undefined;
    const baseOverride: TextStyle =
      customStack && scaled
        ? { ...scaled, fontFamily: customStack }
        : customStack
          ? { fontFamily: customStack }
          : scaled!;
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
