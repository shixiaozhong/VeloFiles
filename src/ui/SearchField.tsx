import type { InputRef } from "nsh";
import { InputGroup, InputGroupInput } from "shadcn-nsh/input-group";
import { IconButton } from "./Button";
import { textMetrics } from "./typography";
import { Icon } from "./Icon";

// Only the group paints the field. The leading icon and clear action stay
// inside its focus edge even in themes that use a halo instead of a line.
export function SearchField(props: {
  value: string;
  onChange: (value: string) => void;
  onClear: () => void;
  clearLabel: string;
  clearTestID?: string;
  clearVisible?: boolean;
  clearTooltip?: string;
  inputRef?: (input: InputRef) => void;
  testID: string;
  placeholder: string;
  accessibilityLabel?: string;
  compact?: boolean;
}) {
  const height = () => props.compact ? 28 : 32;
  return (
    <InputGroup
      size="sm"
      class="flex-row items-center gap-1.5"
      style={{ height: height(), minHeight: height(), paddingHorizontal: 10, flexWrap: "nowrap" }}
    >
      <Icon name="search" size={13} tone="muted" />
      <InputGroupInput
        testID={props.testID}
        ref={props.inputRef}
        value={props.value}
        onValueChange={props.onChange}
        placeholder={props.placeholder}
        accessibilityLabel={props.accessibilityLabel ?? props.placeholder}
        returnKeyType="search"
        class="min-w-0 flex-1"
        style={{ ...textMetrics("control"), height: 24, minHeight: 0, paddingHorizontal: 0, paddingVertical: 0 }}
      />
      <If when={props.clearVisible ?? props.value.length > 0}>
        <IconButton
          icon="x"
          size="xs"
          testID={props.clearTestID}
          accessibilityLabel={props.clearLabel}
          tooltip={props.clearTooltip}
          onPress={props.onClear}
          class="size-4 rounded-full"
        />
      </If>
    </InputGroup>
  );
}
