import type { JSX } from "nsh";
import { Select, SelectContent, SelectItem, SelectOption, SelectTrigger } from "shadcn-nsh/select";
import { Icon, type IconName } from "./Icon";
import { menuSurface } from "./chrome";

const SELECT_WIDTH = 160;

export function SelectField<T extends string>(props: {
  testID?: string;
  width?: number | "fill";
  compact?: boolean;
  /** Show a custom value on the closed trigger without renaming its menu item. */
  selectedLabel?: string;
  accessibilityLabel: string;
  value: T;
  options: readonly { id: T; label: () => string; icon?: IconName }[];
  leading?: JSX.Element;
  onChange: (value: T) => void;
}) {
  const height = () => props.compact ? 28 : 32;
  const optionFor = (value: string) => props.options.find((option) => option.id === value);
  return (
    <Select
      value={props.value}
      onValueChange={(value) => {
        const option = value !== null && optionFor(value);
        if (option) props.onChange(option.id);
      }}
    >
      <SelectTrigger
        testID={props.testID}
        accessibilityLabel={props.accessibilityLabel}
        leading={props.leading}
        size={props.compact ? "sm" : "md"}
        style={{
          ...(props.width === "fill" ? { flex: 1, minWidth: 0 } : { width: props.width ?? SELECT_WIDTH }),
          height: height(), minHeight: height(),
        }}
      />
      <SelectContent
        align={props.compact ? "start" : "end"}
        minWidth={typeof props.width === "number" ? Math.max(props.width, SELECT_WIDTH) : SELECT_WIDTH}
        popupStyle={menuSurface({})}
        listAccessibilityLabel={props.accessibilityLabel}
        renderItem={(item) => (
          <SelectOption
            item={props.selectedLabel ? { ...item, title: optionFor(item.value)?.label() ?? item.title } : item}
            leading={
              <If when={optionFor(item.value)?.icon}>
                {(icon) => <Icon name={icon()} size={14} tone="muted" />}
              </If>
            }
          />
        )}
      >
        <Each of={props.options} key={(option) => option.id}>
          {(option) => (
            <SelectItem value={option().id}>
              {props.selectedLabel && props.value === option().id ? props.selectedLabel : option().label()}
            </SelectItem>
          )}
        </Each>
      </SelectContent>
    </Select>
  );
}
