import { mount, View } from "nsh";
import { createFileDragPointer, FileDragPreview } from "../../src/components/FileDragGhost";
import { createExternalDrop, createExternalFolderTarget, createFolderOnlyHover } from "../../src/components/externalDrop";
import { applyCurrentAppearance, startFileDrag } from "../../src/store";
import { Button } from "../../src/ui";

// The headless host can drop files but cannot hold an OLE hover. Drive the same
// enter/leave callbacks that the file pane and sidebar receive from Windows.
applyCurrentAppearance();
mount(() => {
  const pointer = createFileDragPointer();
  const pane = createExternalDrop(() => "D:\\3mf");
  const drive = createExternalFolderTarget(() => "E:\\Backup");
  const folderOnly = createFolderOnlyHover();
  const start = (name: string, isDir: boolean) => {
    const path = "D:\\3mf\\" + name;
    startFileDrag({ kind: "file-entry", pane: "left", path, name, isDir }, [path], isDir ? [path] : [], false);
    pane.enter({
      name: "samples", path: "D:\\3mf\\samples", isDir: true, isHidden: false,
      size: 0, modifiedMs: 0, extension: "", kind: "folder",
    });
  };
  const emitOver = (x: number, y: number, control: boolean) => {
    pane.over({
      button: "left",
      pressedButton: "left",
      pointerType: "mouse",
      position: { x, y },
      pagePosition: { x, y },
      modifiers: { control, alt: false, shift: false, platform: false, altGraph: false },
    });
  };
  return (
    <View class="flex-1 gap-2 bg-background p-4">
      <Button label="File" onPress={() => start("model.3mf", false)} />
      <Button label="Folder" onPress={() => start("models", true)} />
      <Button label="Over Move" onPress={() => emitOver(120, 80, false)} />
      <Button label="Over Copy" onPress={() => emitOver(240, 140, true)} />
      <Button label="Blank" onPress={() => pane.enter()} />
      <Button label="Drive" onPress={() => { folderOnly.leave(); drive.enter(); pane.leave(); }} />
      <If when={drive.hovered()}><View testID="drive-highlight" class="h-4" /></If>
      <Button label="Tab bar" onPress={() => {
        pane.leave();
        void folderOnly.enter({ uris: [] });
      }} />
      <If when={folderOnly.hovered()}><View testID="folder-only-hint" class="h-4" /></If>
      <FileDragPreview pointer={pointer} />
    </View>
  );
});
