import type { JSX } from "nsh";
import {
  Dialog as ThemedDialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "shadcn-nsh/dialog";
import { textMetrics } from "./typography";

export function Dialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  heading?: JSX.Element;
  description?: string;
  width?: number;
  testID?: string;
  children?: JSX.Element;
  footer?: JSX.Element;
}) {
  return (
    <ThemedDialog open={props.open} onOpenChange={(open) => props.onOpenChange(open)}>
      <DialogContent
        testID={props.testID}
        accessibilityLabel={props.title}
        accessibilityDescription={props.description}
        width={props.width ?? 400}
        scroll={false}
      >
        <DialogHeader>
          <If when={props.heading} else={<DialogTitle style={textMetrics("page")}>{props.title}</DialogTitle>}>
            {props.heading}
          </If>
          <If when={props.description}>
            {(desc) => <DialogDescription style={textMetrics("detail")}>{desc()}</DialogDescription>}
          </If>
        </DialogHeader>
        {props.children}
        <If when={props.footer}><DialogFooter>{props.footer}</DialogFooter></If>
      </DialogContent>
    </ThemedDialog>
  );
}
