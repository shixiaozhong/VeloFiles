import type { JSX } from "nsh";
import { platform, View } from "nsh";
import { Dialog as BaseDialog } from "nsh/base";
import { Text } from "./Text";

export function Dialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  heading?: JSX.Element;
  description?: string;
  class?: string;
  testID?: string;
  children?: JSX.Element;
  footer?: JSX.Element;
}) {
  return (
    <BaseDialog
      open={props.open}
      onOpenChange={(e) => props.onOpenChange(e.open)}
      accessibilityLabel={props.title}
      accessibilityDescription={props.description}
      testID={props.testID}
      animation="fade"
      backdropClass={platform.desktop ? "bg-black/25" : "bg-black/45"}
      class={`m-auto ${props.class ?? "w-[400px]"} max-w-full gap-4 rounded-lg border border-border bg-popover p-5 shadow-xl`}
    >
      <View class="gap-1">
        <If when={props.heading} else={
          <Text role="header" class="text-base font-semibold text-popover-foreground">
            {props.title}
          </Text>
        }>
          {props.heading}
        </If>
        <If when={props.description}>
          {(desc) => <Text class="text-sm text-muted-foreground">{desc()}</Text>}
        </If>
      </View>
      {props.children}
      <If when={props.footer}>
        <View class="flex-row justify-end gap-2">{props.footer}</View>
      </If>
    </BaseDialog>
  );
}
