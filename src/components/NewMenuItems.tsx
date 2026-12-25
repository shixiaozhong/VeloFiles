import { platform } from "nsh";
import { t } from "../i18n";
import { newFileTypes, type NewFileType } from "../newItems";
import { iconStyle, openNewFileDialog, openNewFolderDialog, setActivePane, type PaneId } from "../store";
import { MenuItem, MenuSeparator } from "../ui";
import { resolveSystemIconByPathAsync } from "./FileEntryIcon";

export function NewMenuItems(props: { pane?: PaneId }) {
  const select = (ext?: NewFileType) => {
    if (props.pane) setActivePane(props.pane);
    if (ext) openNewFileDialog(ext);
    else openNewFolderDialog();
  };
  const systemIcon = (ext: string) => iconStyle() === "system"
    ? resolveSystemIconByPathAsync("", !ext, ext) ?? undefined
    : undefined;
  const item = (ext: NewFileType) => (
    <MenuItem
      label={newFileTypes[ext].label()}
      icon={newFileTypes[ext].icon}
      iconUri={ext === "lnk" ? undefined : systemIcon(ext)}
      onSelect={() => select(ext)}
    />
  );

  return (
    <>
      <MenuItem
        label={t("commandBar.newFolder")}
        icon="folder"
        iconUri={systemIcon("")}
        onSelect={() => select()}
      />
      <If when={platform.os === "windows"}>{item("lnk")}</If>
      <MenuSeparator />
      {item("bmp")}
      {item("docx")}
      {item("pptx")}
      {item("xlsx")}
      <MenuSeparator />
      {item("txt")}
      {item("md")}
      {item("csv")}
      {item("json")}
    </>
  );
}
