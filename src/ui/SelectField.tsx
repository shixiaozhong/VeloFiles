import { View, type JSX } from "nsh";
import { Picker, Select, SelectContent, SelectItem, SelectOption, SelectTrigger } from "shadcn-nsh/select";
import { Icon, type IconName } from "./Icon";
import { menuSurface } from "./chrome";
import { Text } from "./Text";

const SELECT_WIDTH = 160;

// Picker fixes its built-in title at 14px. Put the settings value in its leading
// slot and leave the title empty, with the usual 8px gap split around it.
const SETTINGS_PICKER_STYLE = { height: 32, minHeight: 32, gap: 4 };

function SettingPickerLabel(props: { title: string; leading?: JSX.Element }) {
  return (
    <View class="min-w-0 shrink flex-row items-center gap-2">
      {props.leading}
      <Text class="shrink truncate text-[13px]">{props.title}</Text>
    </View>
  );
}

export function SettingPicker(props: { title: string; open: boolean; leading?: JSX.Element }) {
  return (
    <Picker
      title=""
      open={props.open}
      style={{ ...SETTINGS_PICKER_STYLE, minWidth: SELECT_WIDTH, maxWidth: 260 }}
      leading={<SettingPickerLabel title={props.title} leading={props.leading} />}
    />
  );
}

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
  const optionFor = (value: string) => props.options.find((option) => option.id === value);
  const title = () => props.selectedLabel ?? optionFor(props.value)?.label() ?? props.value;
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
        leading={props.compact ? props.leading : <SettingPickerLabel title={title()} leading={props.leading} />}
        size={props.compact ? "sm" : "md"}
        style={{
          ...(props.width === "fill" ? { flex: 1, minWidth: 0 } : { width: props.width ?? SELECT_WIDTH }),
          ...(props.compact ? { height: 28, minHeight: 28 } : SETTINGS_PICKER_STYLE),
        }}
      />
      <SelectContent
        items={props.options.map((option) => ({ value: option.id, title: option.label() }))}
        align={props.compact ? "start" : "end"}
        minWidth={typeof props.width === "number" ? Math.max(props.width, SELECT_WIDTH) : SELECT_WIDTH}
        popupStyle={menuSurface({})}
        listAccessibilityLabel={props.accessibilityLabel}
        renderItem={(item) => (
          <SelectOption
            item={item}
            leading={
              <If when={optionFor(item.value)?.icon}>
                {(icon) => <Icon name={icon()} size={14} tone="muted" />}
              </If>
            }
          />
        )}
      >
        {/* The registered title feeds only the trigger. The list and typeahead use items above. */}
        <SelectItem value={props.value}>{props.compact ? title() : ""}</SelectItem>
      </SelectContent>
    </Select>
  );
}
