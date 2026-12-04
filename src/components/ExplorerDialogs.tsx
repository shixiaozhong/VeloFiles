import type { InputRef } from "nsh";
import { effect, signal, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { ArchiveFormat } from "explorer-fs";
import {
  activeDialog,
  closeDialog,
  compressEntries,
  createFile,
  createFolder,
  renameEntry,
} from "../store";
import { Button, Dialog, Field, MOTION_CLASSES } from "../ui";

const ARCHIVE_FORMATS: { id: ArchiveFormat; label: string; ext: string }[] = [
  { id: "zip", label: "ZIP", ext: ".zip" },
  { id: "sevenZ", label: "7z", ext: ".7z" },
  { id: "tarGz", label: "TAR.GZ", ext: ".tar.gz" },
  { id: "tarXz", label: "TAR.XZ", ext: ".tar.xz" },
  { id: "tar", label: "TAR", ext: ".tar" },
];

export function ExplorerDialogs() {
  const name = signal("");
  const format = signal<ArchiveFormat>("zip");
  const error = signal<string | null>(null);
  let nameInput: InputRef | undefined;

  const singleDialog = () => {
    const dlg = activeDialog();
    return dlg && dlg.kind !== "batchRename" ? dlg : null;
  };

  effect(() => {
    const dlg = singleDialog();
    error.set(null);
    if (!dlg) {
      name.set("");
      return;
    }
    if (dlg.kind === "rename") {
      name.set(dlg.entry.name);
    } else if (dlg.kind === "compress") {
      name.set(dlg.defaultName);
      format.set("zip");
    } else if (dlg.kind === "newFolder") {
      name.set("New folder");
    } else {
      name.set("untitled.txt");
    }
    setTimeout(() => nameInput?.focus(), 0);
  });

  const title = () => {
    const dlg = singleDialog();
    if (!dlg) return "";
    if (dlg.kind === "newFolder") return "New folder";
    if (dlg.kind === "newFile") return "New file";
    if (dlg.kind === "compress") return "Compress archive";
    return `Rename “${dlg.entry.name}”`;
  };

  const commitLabel = () => {
    const dlg = singleDialog();
    if (!dlg) return "Create";
    if (dlg.kind === "rename") return "Rename";
    if (dlg.kind === "compress") return "Compress";
    return "Create";
  };

  const submit = () => {
    const dlg = singleDialog();
    if (!dlg) return;
    const trimmed = name().trim();
    if (!trimmed) {
      error.set("Enter a name.");
      return;
    }
    if (dlg.kind === "compress") {
      const fmt = format();
      closeDialog();
      void compressEntries(fmt, dlg.paths, trimmed, dlg.pane);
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
      open={singleDialog() !== null}
      onOpenChange={(open) => {
        if (!open) closeDialog();
      }}
      title={title()}
      footer={
        <>
          <Button label="Cancel" variant="secondary" size="md" onPress={closeDialog} />
          <Button
            label={commitLabel()}
            variant="primary"
            size="md"
            testID="dialog-submit"
            onPress={submit}
          />
        </>
      }
    >
      <View class="gap-3">
        <Field
          ref={(r) => (nameInput = r)}
          label={singleDialog()?.kind === "compress" ? "Archive name" : "Name"}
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

        <If when={singleDialog()?.kind === "compress"}>
          <View class="gap-1.5">
            <Text class="text-xs font-medium text-muted-foreground">Format</Text>
            <View class="flex-row flex-wrap gap-1.5">
              <Each of={ARCHIVE_FORMATS} key={(f) => f.id}>
                {(fmt) => {
                  const selected = () => format() === fmt().id;
                  return (
                    <BaseButton
                      selected={selected()}
                      accessibilityLabel={`${fmt().label} format`}
                      onPress={() => format.set(fmt().id)}
                      class={`h-8 flex-1 min-w-[18%] items-center justify-center rounded-(--radius) border px-2 focus-visible:outline-2 focus-visible:outline-ring ${
                        selected()
                          ? "border-primary bg-accent"
                          : "border-border bg-card hover:bg-muted"
                      } ${MOTION_CLASSES.hoverWash}`}
                    >
                      <Text
                        class={`text-xs ${
                          selected() ? "font-semibold text-foreground" : "text-muted-foreground"
                        }`}
                      >
                        {fmt().label}
                      </Text>
                    </BaseButton>
                  );
                }}
              </Each>
            </View>
          </View>
        </If>
      </View>
    </Dialog>
  );
}
