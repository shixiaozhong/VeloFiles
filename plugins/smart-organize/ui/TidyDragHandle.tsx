import { extension } from "./plugin";
import { View } from "nsh";

type TidyDrag = { kind: "tidy-rule" | "tidy-step"; id: string };

export function TidyDragHandle(props: {
  kind: TidyDrag["kind"];
  id: string;
  index: number;
  label: string;
  accessibilityLabel: string;
  testID: string;
  reorder: (id: string, index: number) => void;
}) {
  const accepts = (value: unknown): value is TidyDrag =>
    !!value && typeof value === "object" && "kind" in value && value.kind === props.kind &&
    "id" in value && typeof value.id === "string" && value.id !== props.id;

  return (
    <>
      {/* The receiving row includes half of the gap on either side. */}
      <View
        style={{ ...extension.api.theme.rowShape(), pointerEvents: "none" }}
        class="absolute inset-x-0 -inset-y-[3px] data-drag-over:bg-primary/10 data-drag-over:ring-2 data-drag-over:ring-inset data-drag-over:ring-primary"
        canDrop={accepts}
        onDrop={({ value }) => {
          if (accepts(value)) props.reorder(value.id, props.index);
        }}
      />
      <View
        testID={props.testID}
        focusable
        accessibilityLabel={props.accessibilityLabel}
        style={{ cursor: "grab" }}
        dragValue={{ kind: props.kind, id: props.id }}
        dragPreview={
          <View style={extension.api.theme.panelStyle("popover", true)} class="pointer-events-none flex-row items-center gap-2 border border-primary/50 bg-popover px-2.5 py-1.5">
            <extension.ui.Icon name="grip-vertical" size={14} tone="primary" />
            <extension.ui.Text class="max-w-64 truncate font-medium text-popover-foreground">{props.label}</extension.ui.Text>
          </View>
        }
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") props.reorder(props.id, props.index - 1);
          if (e.key === "ArrowDown") props.reorder(props.id, props.index + 1);
        }}
        class="h-full w-5 shrink-0 items-center justify-center opacity-60 hover:opacity-100 data-dragging:opacity-45 focus-visible:outline-2 focus-visible:outline-ring"
      >
        <extension.ui.Icon name="grip-vertical" size={14} tone="muted" />
      </View>
    </>
  );
}
