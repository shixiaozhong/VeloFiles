import { Badge as ThemedBadge } from "shadcn-nsh/badge";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription, EmptyContent } from "shadcn-nsh/empty";
import { Progress } from "shadcn-nsh/progress";
import { Separator as ThemedSeparator } from "shadcn-nsh/separator";
import type { JSX, StyleProp, TextStyle } from "nsh";
import { fontScale } from "nsh";
import { TooltipBubble } from "./Button";
import { Icon, type IconName } from "./Icon";
import { Text } from "./Text";
import { textMetrics, type TextVariant } from "./typography";

/** Estimate breadcrumb widths before the address bar decides which segments to collapse. */
export function estimateRenderedTextWidth(text: string, variant?: TextVariant, className = ""): number {
  if (!text) return 0;
  const metrics = textMetrics(variant, className);
  const weightScale = Number(metrics.fontWeight) >= 500 || /\bfont-(medium|semibold|bold)\b/.test(className) ? 1.04 : 1;
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x200b && code <= 0x200f) ||
      code === 0x2060 ||
      (code >= 0x0300 && code <= 0x036f) ||
      (code >= 0x064b && code <= 0x065f) ||
      code === 0x0670
    ) {
      continue;
    } else if (
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      units += 0.96;
    } else if ("ilI1.,:;!|'`()[] ".includes(text[i])) {
      units += 0.27;
    } else if ("fjrt-·".includes(text[i])) {
      units += 0.35;
    } else if ("mwMWQG@%".includes(text[i])) {
      units += 0.78;
    } else if (code >= 65 && code <= 90) {
      units += 0.63;
    } else if (
      (code >= 0x0600 && code <= 0x06ff) ||
      (code >= 0x0750 && code <= 0x077f) ||
      (code >= 0x08a0 && code <= 0x08ff) ||
      (code >= 0xfb50 && code <= 0xfdff) ||
      (code >= 0xfe70 && code <= 0xfeff)
    ) {
      units += 0.66;
    } else {
      units += 0.51;
    }
  }
  return (units * metrics.fontSize * weightScale + (metrics.letterSpacing ?? 0) * (text.length - 1)) * fontScale();
}

// NSH shows the full text on overflow. Supply a hint only when the label
// omits useful information, such as a hidden extension or the parent path.
export function TruncatedText(props: {
  text: string;
  variant?: TextVariant;
  tooltipText?: string;
  // Legacy extension props. The text's actual style and line clamp determine overflow.
  maxLines?: number;
  knownWidth?: number;
  class?: string;
  style?: StyleProp<TextStyle>;
  disabled?: boolean;
}) {
  return (
    <Text
      variant={props.variant}
      class={props.class}
      style={props.style}
      tooltip={
        !props.disabled && props.tooltipText && props.tooltipText !== props.text
          ? <TooltipBubble label={props.tooltipText} />
          : undefined
      }
    >
      {props.text}
    </Text>
  );
}

export function Separator(props: { vertical?: boolean; class?: string }) {
  return (
    <ThemedSeparator
      orientation={props.vertical ? "vertical" : "horizontal"}
      class={`${props.vertical ? "h-4 mx-1" : "my-1"} ${props.class ?? ""}`}
    />
  );
}

export function ProgressBar(props: {
  value: number;
  indeterminate?: boolean;
  tone?: "primary" | "destructive" | "warning";
  class?: string;
}) {
  return (
    <Progress
      value={Math.max(0, Math.min(100, props.value * 100))}
      indeterminate={props.indeterminate}
      tone={props.tone ?? "primary"}
      height={6}
      class={props.class}
    />
  );
}

export function Badge(props: {
  label: string;
  tone?: "default" | "primary" | "success" | "warning" | "destructive" | "muted";
  class?: string;
}) {
  const tone = () => {
    const value = props.tone;
    return !value || value === "default" || value === "muted" ? "neutral" : value;
  };
  return (
    <ThemedBadge size="sm" tone={tone()} variant={props.tone === "muted" ? "outline" : "default"} class={props.class}>
      {props.label}
    </ThemedBadge>
  );
}

export function EmptyState(props: {
  icon: IconName;
  title: string;
  description?: string;
  action?: JSX.Element;
}) {
  return (
    <Empty class="flex-1" selectable={false}>
      <EmptyHeader>
        <EmptyMedia variant="icon"><Icon name={props.icon} size={22} tone="muted" /></EmptyMedia>
        <EmptyTitle style={textMetrics("section")}>{props.title}</EmptyTitle>
        <If when={props.description}>
          {(desc) => <EmptyDescription style={textMetrics("detail")}>{desc()}</EmptyDescription>}
        </If>
      </EmptyHeader>
      <If when={props.action}><EmptyContent>{props.action}</EmptyContent></If>
    </Empty>
  );
}
