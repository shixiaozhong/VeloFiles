import type { JSX } from "nsh";
import { Text, View } from "nsh";
import { Icon, type IconName } from "./Icon";

export function Separator(props: { vertical?: boolean; class?: string }) {
  return (
    <View
      class={`${props.vertical ? "h-4 w-px mx-1" : "h-px w-full my-1"} bg-border ${props.class ?? ""}`}
    />
  );
}

export function ProgressBar(props: { value: number; indeterminate?: boolean; class?: string }) {
  const pct = () => Math.max(0, Math.min(100, Math.round(props.value * 100)));
  return (
    <View class={`h-1.5 w-full overflow-hidden rounded-full bg-muted ${props.class ?? ""}`}>
      <If
        when={props.indeterminate}
        else={
          <View
            class="h-full rounded-full bg-primary"
            style={{ width: `${pct()}%` }}
          />
        }
      >
        <View class="h-full w-1/3 rounded-full bg-primary/70" />
      </If>
    </View>
  );
}

export function Badge(props: { label: string; class?: string }) {
  return (
    <View class={`rounded-sm bg-secondary px-1.5 py-0.5 ${props.class ?? ""}`}>
      <Text class="text-xs text-muted-foreground">{props.label}</Text>
    </View>
  );
}

export function EmptyState(props: {
  icon: IconName;
  title: string;
  description?: string;
  action?: JSX.Element;
}) {
  return (
    <View class="flex-1 items-center justify-center gap-3 p-8">
      <View class="size-12 items-center justify-center rounded-full bg-muted">
        <Icon name={props.icon} size={22} tone="muted" />
      </View>
      <View class="items-center gap-1">
        <Text class="text-sm font-medium text-foreground">{props.title}</Text>
        <If when={props.description}>
          {(desc) => <Text class="text-xs text-muted-foreground">{desc()}</Text>}
        </If>
      </View>
      <If when={props.action}>{props.action}</If>
    </View>
  );
}
