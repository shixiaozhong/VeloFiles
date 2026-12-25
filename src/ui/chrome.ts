import type { ViewStyle } from "nsh";
import {
  MEDIA_GROUND, alpha, colors, control, currentTheme, feedback, rounded, resolveSurface,
  shape, toneTint, type Tone,
} from "shadcn-nsh/theme";

// A menu overlays dense filenames. The window may be translucent, but the
// menu needs its own opaque ground even when native blur is unavailable.
export function menuSurface(style: ViewStyle): ViewStyle {
  return { ...style, backgroundColor: colors.popover };
}

// Keep the explorer's measured row heights, insets and drag targets. Only read
// paint here. Each call runs in a reactive prop, including on recycled rows.
function wash(state: "hover" | "active" | "focus", color: string) {
  return `${state}:bg-[color:${color.replaceAll(/\s+/g, "_")}]`;
}

export function rowFeedback(selected = false) {
  const list = control("list");
  if (selected) return `${list.selectedFillClass} ${wash("hover", list.selectedHover)} ${wash("active", list.selectedHover)}`;
  return `${list.hoverClass} ${wash("active", list.selected)}`;
}

// The file cursor can move independently of the selection.
// Never let a hover wash obscure a drop target or the current keyboard row.
export function rowState(selected: boolean, cursor = false, drop = false) {
  if (drop) return dropFeedback();
  if (cursor) return `border-ring ${selected ? rowFeedback(true) : control("list").fillClass}`;
  return `border-transparent ${rowFeedback(selected)}`;
}

// Drop hints span panels, rows and tab targets. Use the preset's tinted
// button face under the pointer and its muted surface for the idle hint.
export function dropFeedback(active = true) {
  if (!active) return "border-border bg-muted";
  const face = control("button").tinted.style.backgroundColor;
  const fill = typeof face === "string" ? face : toneTint("primary");
  return `border-primary bg-[color:${fill.replaceAll(/\s+/g, "_")}]`;
}

export function checkedRow(checked: boolean) {
  return `border-border ${checked ? "" : "bg-card"} ${rowFeedback(checked)}`;
}

export function containerShape(): ViewStyle {
  return rounded(shape.container);
}

export function rowShape(): ViewStyle {
  return rounded(shape.control);
}

function selectedTabStyle(): ViewStyle {
  const { style } = control("tabs").indicator;
  return {
    backgroundColor: style.backgroundColor ?? colors.card,
    boxShadow: style.boxShadow ?? "none",
    borderColor: style.borderColor ?? colors.border,
  };
}

export function navigationFeedback(selected: boolean) {
  return selected ? "" : rowFeedback();
}

// Top-level navigation shares the selected tab face and the card corner
// token. Keep the compact control radius for file rows and inline actions.
export function navigationStyle(selected: boolean, cursor = false, drop = false): ViewStyle {
  return {
    ...containerShape(),
    ...compactPress().transition,
    ...(selected ? selectedTabStyle() : {}),
    // Navigation rows keep their existing one-point cursor/drag border slot.
    borderColor: cursor ? colors.ring : "transparent",
    ...(drop ? control("button").tinted.style : {}),
  };
}

export function disabledFade() {
  return `disabled:opacity-[${feedback.disabled.contentOpacity}]`;
}

export function menuFeedback() {
  const { option, hover, selectedHover } = control("list");
  // Mixed shell icons and color swatches keep their own ink. A solid option
  // highlight requires changing all ink, so use the theme's list wash there.
  const color = option.contentInk === null ? option.highlight : hover;
  return `${wash("hover", color)} ${wash("focus", color)} ${wash("active", selectedHover)}`;
}

export function compactPress() {
  return feedback.press("ghost", { compact: true });
}

export function focusRing() {
  return feedback.focusRing({ inset: true });
}

// Existing one-point border slots stay in the layout even for borderless
// themes. Do not import native window materials into an in-window overlay.
export function panelStyle(kind: "card" | "popover" | "modal", statusEdge = false): ViewStyle {
  const surface = kind === "card"
    ? resolveSurface({ role: "card" })
    : resolveSurface({ layer: kind, host: "view" });
  const face = surface.style;
  return {
    ...rounded(kind === "modal" ? shape.modal : shape.container),
    boxShadow: face.boxShadow ?? "none",
    ...(statusEdge ? {} : { borderColor: face.borderColor ?? "transparent" }),
  };
}

export function addressStyle(focused: boolean, translucent: boolean): ViewStyle {
  const field = control("field");
  const classic = currentTheme() === "classic";
  const radius = classic ? 16 : Math.min(16, field.radius);
  const bottom = classic ? radius : Math.min(radius, field.bottomRadius);
  const edge = field.sideColor ?? colors.border;
  return {
    ...rounded(radius),
    borderBottomLeftRadius: bottom,
    borderBottomRightRadius: bottom,
    borderColor: edge,
    borderBottomColor: focused ? colors.primaryLine : edge,
    boxShadow: field.shadow,
    ...(translucent || classic ? {} : { backgroundColor: focused ? field.focusFace ?? field.face : field.face }),
  };
}

export function tabStyle(selected: boolean): ViewStyle {
  const radius = Math.min(12, shape.container);
  return {
    borderTopLeftRadius: radius,
    borderTopRightRadius: radius,
    borderCurve: shape.curve,
    ...(selected ? selectedTabStyle() : {}),
  };
}

export function segmentTrack(): ViewStyle {
  const { track } = control("tabs");
  return {
    ...rounded(Math.min(14, track.corner)),
    backgroundColor: track.face ?? colors.muted,
    boxShadow: track.style.boxShadow ?? "none",
  };
}

export function segmentStyle(selected: boolean): ViewStyle {
  const tabs = control("tabs");
  const face = tabs.indicator.style;
  return {
    ...rounded(Math.min(12, tabs.track.corner), 2),
    ...(selected ? {
      backgroundColor: face.backgroundColor ?? colors.card,
      boxShadow: face.boxShadow ?? "none",
      borderColor: face.borderColor ?? "transparent",
    } : {}),
  };
}

// Choice buttons retain the explorer's measured border slots, hit targets and
// accessibility semantics. Only their paint comes from the active preset.
export type CompactKind = "choice" | "action" | "swatch" | "tile" | "segment";

export function choiceStyle(selected: boolean, kind: CompactKind = "choice", disabled = false): ViewStyle {
  const button = control("button");
  const on = selected || kind === "action";
  const surface = kind === "segment" ? segmentStyle(selected)
    : kind === "tile" ? {
      ...panelStyle("card"),
      backgroundColor: colors.card,
      ...(on ? button.tinted.style : {}),
    } : {
      ...(kind === "swatch" ? {} : rounded(button.corner("sm"))),
      ...(on ? button.tinted.style : kind === "swatch" ? { borderColor: "transparent" } : button.outline.style),
    };
  return {
    ...surface,
    ...compactPress().transition,
    ...(disabled ? feedback.disabled.replaceFace
      ? feedback.disabled.style
      : { opacity: feedback.disabled.contentOpacity } : {}),
  };
}

export function choiceHover(outlined: boolean): ViewStyle {
  const hover = control("button").outline.hover;
  return outlined && hover ? { backgroundColor: hover } : feedback.hoverStyle();
}

export function choicePress(outlined: boolean): ViewStyle {
  const { press, pressShadow } = control("button").outline;
  return {
    ...compactPress().activeStyle,
    ...(outlined && press ? { backgroundColor: press } : {}),
    ...(outlined && pressShadow ? { boxShadow: pressShadow } : {}),
  };
}

export function mediaOverlayStyle(): ViewStyle {
  return { backgroundColor: alpha(MEDIA_GROUND, 0.55) };
}

export function selectionBoxStyle(): ViewStyle {
  return { ...rounded(shape.control / 2), ...control("button").tinted.style };
}

export function badgeStyle(tone?: Tone): ViewStyle {
  return {
    ...rounded(control("badge").corner),
    ...(tone ? { backgroundColor: toneTint(tone) } : {}),
  };
}

export function modalCorners(side: "top" | "bottom"): ViewStyle {
  // The header and body can paint over the frame during the opening animation.
  const radius = Math.max(0, shape.modal - 1);
  return side === "top"
    ? { borderCurve: shape.curve, borderTopLeftRadius: radius, borderTopRightRadius: radius }
    : { borderCurve: shape.curve, borderBottomLeftRadius: radius, borderBottomRightRadius: radius };
}

export function previewStyle(inset = 0): ViewStyle {
  return rounded(shape.container, inset);
}
