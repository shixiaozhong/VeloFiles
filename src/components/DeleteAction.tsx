import type { FileEntry } from "explorer-fs";
import { signal, View } from "nsh";
import { t } from "../i18n";
import { confirmDelete, shortcutLabel } from "../store";
import { IconButton, MenuQuickAction } from "../ui";

export function DeleteAction(props: {
  disabled?: boolean;
  menuEntries?: () => FileEntry[];
  countSuffix?: string;
}) {
  const shiftHovered = signal(false);
  const shortcut = () => shortcutLabel(shiftHovered() ? "permanentDelete" : "deleteToTrash");
  const menuLabel = () =>
    shiftHovered() ? t("common.deletePermanentlyEllipsis") : t("common.moveToRecycleBinEllipsis");

  // BaseButton and BaseMenuItem omit modifiers from activation. Capture the
  // actual press separately so a previous hover cannot request permanent deletion.
  let shiftPressed = false;
  const reset = () => {
    shiftPressed = false;
    shiftHovered.set(false);
  };
  const activate = () => {
    const permanent = shiftPressed;
    reset();
    void confirmDelete(props.menuEntries?.(), permanent);
  };

  return (
    <View
      onMouseMove={(e) => shiftHovered.set(e.modifiers.shift)}
      onMouseLeave={reset}
      onTouchStartCapture={(e) => {
        shiftPressed = !props.disabled && e.modifiers.shift;
      }}
      onTouchCancelCapture={reset}
    >
      <If
        when={!!props.menuEntries}
        else={
          <IconButton
            icon="trash-2"
            size="xs"
            accessibilityLabel={
              shiftHovered() ? t("common.deletePermanently") : t("common.moveToRecycleBin")
            }
            shortcut={shortcut()}
            iconTone={props.disabled ? "muted" : "destructive"}
            disabled={props.disabled}
            onPress={activate}
          />
        }
      >
        <MenuQuickAction
          label={`${menuLabel()}${props.countSuffix ?? ""}`}
          icon="trash-2"
          shortcut={shortcut()}
          destructive
          onSelect={activate}
        />
      </If>
    </View>
  );
}
