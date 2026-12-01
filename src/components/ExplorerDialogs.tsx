import { effect, signal } from "nsh";
import {
  activeDialog,
  closeDialog,
  createFile,
  createFolder,
  renameEntry,
} from "../store";
import { Button, Dialog, Field } from "../ui";

export function ExplorerDialogs() {
  const name = signal("");
  const error = signal<string | null>(null);

  effect(() => {
    const dlg = activeDialog();
    error.set(null);
    if (!dlg) {
      name.set("");
      return;
    }
    if (dlg.kind === "rename") {
      name.set(dlg.entry.name);
    } else if (dlg.kind === "newFolder") {
      name.set("New folder");
    } else {
      name.set("untitled.txt");
    }
  });

  const title = () => {
    const dlg = activeDialog();
    if (!dlg) return "";
    if (dlg.kind === "newFolder") return "New folder";
    if (dlg.kind === "newFile") return "New file";
    return `Rename “${dlg.entry.name}”`;
  };

  const commitLabel = () => {
    const dlg = activeDialog();
    if (!dlg) return "Create";
    return dlg.kind === "rename" ? "Rename" : "Create";
  };

  const submit = () => {
    const dlg = activeDialog();
    if (!dlg) return;
    const trimmed = name().trim();
    if (!trimmed) {
      error.set("Enter a name.");
      return;
    }
    let err: string | null = null;
    if (dlg.kind === "newFolder") {
      err = createFolder(trimmed);
    } else if (dlg.kind === "newFile") {
      err = createFile(trimmed);
    } else {
      err = renameEntry(dlg.entry, trimmed);
    }
    if (err) {
      error.set(err);
    }
  };

  return (
    <Dialog
      open={activeDialog() !== null}
      onOpenChange={(open) => {
        if (!open) closeDialog();
      }}
      title={title()}
      footer={
        <>
          <Button label="Cancel" variant="secondary" size="md" onPress={closeDialog} />
          <Button label={commitLabel()} variant="primary" size="md" onPress={submit} />
        </>
      }
    >
      <Field
        label="Name"
        value={name()}
        onChange={(v) => {
          name.set(v);
          if (error()) error.set(null);
        }}
        error={error()}
        returnKeyType="done"
        onSubmit={submit}
        testID="dialog-name-input"
      />
    </Dialog>
  );
}
