import type { InputRef } from "nsh";
import { effect, linkedSignal, View } from "nsh";
import { Button as BaseButton, Switch } from "nsh/base";
import type { ArchiveFormat } from "explorer-fs";
import { OsShell } from "os-shell";
import { newFileTitle, suggestedFileName } from "../newItems";
import { t } from "../i18n";
import {
  activeDialog,
  closeDialog,
  compressEntries,
  createFile,
  createFolder,
  currentPath,
  extractArchiveEntry,
  rawEntries,
  resolveArchivePasswordPrompt,
} from "../store";
import { Button, Dialog, Field, Input, MOTION_CLASSES, Text } from "../ui";

const ARCHIVE_FORMATS: { id: ArchiveFormat; label: string; ext: string }[] = [
  { id: "zip", label: "ZIP", ext: ".zip" },
  { id: "sevenZ", label: "7z", ext: ".7z" },
  { id: "tarGz", label: "TAR.GZ", ext: ".tar.gz" },
  { id: "tarXz", label: "TAR.XZ", ext: ".tar.xz" },
  { id: "tar", label: "TAR", ext: ".tar" },
];

export function ExplorerDialogs() {
  let nameInput: InputRef | undefined;
  let targetInput: InputRef | undefined;
  let passwordInput: InputRef | undefined;

  const singleDialog = () => {
    const dlg = activeDialog();
    return dlg && dlg.kind !== "batchRename" ? dlg : null;
  };

  const name = linkedSignal(() => {
    const dlg = singleDialog();
    if (!dlg || dlg.kind === "archivePassword") return "";
    if (dlg.kind === "extract") return dlg.defaultDestDir;
    if (dlg.kind === "compress") return dlg.defaultName;
    if (dlg.kind === "newFolder") return t("dialogs.newFolderDefault");
    return dlg.defaultName;
  });
  const shortcut = () => {
    const dlg = singleDialog();
    return dlg?.kind === "newFile" && dlg.ext === "lnk" ? dlg : null;
  };
  const target = linkedSignal(() => shortcut()?.target ?? "");
  const shortcutName = linkedSignal(() => shortcut()?.defaultName ?? "");
  const targetError = linkedSignal<string | null>(() => {
    void shortcut();
    return null;
  });
  const password = linkedSignal(() => {
    void singleDialog();
    return "";
  });
  const format = linkedSignal<ArchiveFormat>(() => {
    void singleDialog();
    return "zip";
  });
  const showExtractedFiles = linkedSignal(() => {
    void singleDialog();
    return true;
  });
  const browsingFolder = linkedSignal(() => {
    void singleDialog();
    return false;
  });
  const error = linkedSignal<string | null>(() => {
    const dlg = singleDialog();
    return dlg?.kind === "archivePassword" && dlg.invalidAttempt
      ? t("dialogs.wrongPassword")
      : null;
  });

  effect(() => {
    const dlg = singleDialog();
    if (!dlg) return;
    if (dlg.kind === "archivePassword") {
      setTimeout(() => passwordInput?.focus(), 0);
      return;
    }
    const timer = setTimeout(() => {
      if (dlg.kind === "newFile" && dlg.ext === "lnk" && !dlg.target) {
        targetInput?.focus();
        return;
      }
      nameInput?.focus();
      if (dlg.kind === "newFile" && name() === dlg.defaultName) {
        nameInput?.setSelection(0, dlg.defaultName.lastIndexOf("."));
      }
    }, 0);
    return () => clearTimeout(timer);
  });

  const title = () => {
    const dlg = singleDialog();
    if (!dlg) return "";
    if (dlg.kind === "newFolder") return t("dialogs.newFolderTitle");
    if (dlg.kind === "newFile") return newFileTitle(dlg.ext);
    if (dlg.kind === "extract") return t("dialogs.extractTitle");
    if (dlg.kind === "archivePassword") return t("dialogs.archivePasswordTitle");
    return t("dialogs.compressTitle");
  };

  const commitLabel = () => {
    const dlg = singleDialog();
    if (!dlg) return t("common.create");
    if (dlg.kind === "compress") return t("dialogs.compressAction");
    if (dlg.kind === "extract") return t("dialogs.extractAction");
    if (dlg.kind === "archivePassword") return t("dialogs.unlockAction");
    return t("common.create");
  };

  const supportsCompressPassword = () => format() === "zip" || format() === "sevenZ";

  const browseExtractDest = async () => {
    if (browsingFolder()) return;
    browsingFolder.set(true);
    try {
      const picked = await OsShell.pickFolder(name().trim(), t("dialogs.extractBrowseTitle"));
      if (picked) {
        name.set(picked);
        if (error()) error.set(null);
      }
    } catch (err) {
      error.set(err instanceof Error ? err.message : String(err));
    } finally {
      browsingFolder.set(false);
    }
  };

  const browseShortcut = async (folder: boolean) => {
    const dlg = shortcut();
    if (!dlg || browsingFolder()) return;
    browsingFolder.set(true);
    try {
      const picked = folder
        ? await OsShell.pickFolder(currentPath(), t("dialogs.chooseFolder"))
        : await OsShell.pickFile(currentPath(), t("dialogs.chooseFile"), t("dialogs.allFiles"), "*.*");
      if (!picked || shortcut() !== dlg) return;
      target.set(picked);
      if (name() === shortcutName()) {
        const leaf = picked.split(/[\\/]/).filter(Boolean).pop();
        const stem = leaf && !leaf.endsWith(":") ? t("dialogs.shortcutName", { name: leaf }) : newFileTitle("lnk");
        const suggested = suggestedFileName(stem, "lnk", rawEntries());
        shortcutName.set(suggested);
        name.set(suggested);
      }
      targetError.set(null);
      error.set(null);
    } catch (err) {
      if (shortcut() === dlg) targetError.set(err instanceof Error ? err.message : String(err));
    } finally {
      if (shortcut() === dlg) browsingFolder.set(false);
    }
  };

  const submit = () => {
    const dlg = singleDialog();
    if (!dlg) return;
    if (dlg.kind === "archivePassword") {
      const pw = password();
      if (!pw) {
        error.set(t("dialogs.enterPassword"));
        return;
      }
      resolveArchivePasswordPrompt(pw);
      return;
    }
    const trimmed = name().trim();
    if (dlg.kind === "extract") {
      if (!trimmed) {
        error.set(t("dialogs.enterDestPath"));
        return;
      }
      const openAfter = showExtractedFiles();
      closeDialog();
      void extractArchiveEntry(dlg.entry, false, dlg.pane, trimmed, {
        showWhenComplete: openAfter,
      });
      return;
    }
    if (!trimmed) {
      error.set(t("dialogs.enterName"));
      return;
    }
    if (dlg.kind === "compress") {
      const fmt = format();
      const pw = supportsCompressPassword() ? password() : "";
      closeDialog();
      void compressEntries(fmt, dlg.paths, trimmed, dlg.pane, pw || undefined);
      return;
    }
    if (dlg.kind === "newFolder") {
      const err = createFolder(trimmed);
      if (err) error.set(err);
      return;
    }
    const suffix = "." + dlg.ext;
    if (trimmed.toLowerCase() === suffix) {
      error.set(t("dialogs.enterName"));
      return;
    }
    // Plain text also serves as the existing free-form file creator.
    const keepName = trimmed.toLowerCase().endsWith(suffix) || (dlg.ext === "txt" && trimmed.includes("."));
    const err = createFile(keepName ? trimmed : trimmed + suffix, dlg.ext, target().trim().replace(/^"(.*)"$/, "$1"));
    if (dlg.ext === "lnk" && err === t("dialogs.invalidShortcutTarget")) {
      targetError.set(err);
      targetInput?.focus();
    } else if (err) {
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
          <Button label={t("common.cancel")} variant="secondary" size="md" onPress={closeDialog} />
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
        <If
          when={singleDialog()?.kind === "archivePassword"}
          else={
            <If
              when={singleDialog()?.kind === "extract"}
              else={
                <>
                  <If when={shortcut()}>
                    <View class="gap-2">
                      <Field
                        ref={(r) => (targetInput = r)}
                        label={t("dialogs.shortcutTarget")}
                        error={targetError()}
                        value={target()}
                        placeholder={t("dialogs.shortcutPlaceholder")}
                        onChange={(value) => {
                          target.set(value);
                          if (targetError()) targetError.set(null);
                        }}
                        testID="shortcut-target-input"
                        onSubmit={submit}
                      />
                      <View class="flex-row gap-2">
                        <Button
                          label={t("dialogs.chooseFile")}
                          icon="file"
                          variant="outline"
                          size="sm"
                          disabled={browsingFolder()}
                          onPress={() => void browseShortcut(false)}
                        />
                        <Button
                          label={t("dialogs.chooseFolder")}
                          icon="folder-open"
                          variant="outline"
                          size="sm"
                          disabled={browsingFolder()}
                          onPress={() => void browseShortcut(true)}
                        />
                      </View>
                    </View>
                  </If>
                  <Field
                    ref={(r) => (nameInput = r)}
                    label={singleDialog()?.kind === "compress" ? t("dialogs.archiveName") : t("common.name")}
                    value={name()}
                    onChange={(v) => {
                      name.set(v);
                      if (error()) error.set(null);
                    }}
                    error={error()}
                    returnKeyType="done"
                    onSubmit={submit}
                    selectTextOnFocus={
                      singleDialog()?.kind === "newFolder" && name() === t("dialogs.newFolderDefault")
                    }
                    testID="dialog-name-input"
                  />

                  <If when={singleDialog()?.kind === "compress"}>
                    <View class="gap-1.5">
                      <Text class="text-xs font-medium text-muted-foreground">{t("dialogs.format")}</Text>
                      <View class="flex-row flex-wrap gap-1.5">
                        <Each of={ARCHIVE_FORMATS} key={(f) => f.id}>
                          {(fmt) => {
                            const selected = () => format() === fmt().id;
                            return (
                              <BaseButton
                                selected={selected()}
                                accessibilityLabel={t("dialogs.formatLabel", { label: fmt().label })}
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

                    <If when={supportsCompressPassword()}>
                      <Field
                        label={t("dialogs.compressPassword")}
                        placeholder={t("dialogs.compressPasswordPlaceholder")}
                        value={password()}
                        onChange={(v) => password.set(v)}
                        masked
                        returnKeyType="done"
                        onSubmit={submit}
                        testID="dialog-compress-password-input"
                      />
                    </If>
                  </If>
                </>
              }
            >
              <View class="gap-3">
                <Text class="truncate text-xs text-muted-foreground">
                  {(() => {
                    const dlg = singleDialog();
                    return dlg?.kind === "extract" ? dlg.entry.name : "";
                  })()}
                </Text>
                <View class="gap-1.5">
                  <Text class="text-xs font-medium text-muted-foreground">
                    {t("dialogs.extractDestLabel")}
                  </Text>
                  <View class="flex-row items-center gap-2">
                    <Input
                      ref={(r) => (nameInput = r)}
                      value={name()}
                      placeholder={t("dialogs.extractDestPlaceholder")}
                      onChange={(v) => {
                        name.set(v);
                        if (error()) error.set(null);
                      }}
                      returnKeyType="done"
                      onSubmit={submit}
                      testID="dialog-extract-dest-input"
                      class="flex-1 min-w-0"
                    />
                    <Button
                      label={t("dialogs.extractBrowse")}
                      icon="folder-open"
                      variant="outline"
                      size="md"
                      disabled={browsingFolder()}
                      testID="dialog-extract-browse-btn"
                      onPress={() => void browseExtractDest()}
                      class="shrink-0"
                    />
                  </View>
                  <If when={error()}>
                    {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
                  </If>
                </View>
                <View class="flex-row items-center gap-2.5 pt-0.5">
                  <Switch
                    checked={showExtractedFiles()}
                    onChange={({ checked }) => showExtractedFiles.set(checked)}
                    accessibilityLabel={t("dialogs.extractShowFiles")}
                    testID="dialog-extract-show-switch"
                    trackClass="w-9 rounded-full bg-muted p-0.5 transition-colors checked:bg-primary"
                    thumbClass="size-3.5 rounded-full bg-card shadow-xs transition-transform checked:translate-x-4.5"
                  />
                  <Text class="text-xs text-foreground">{t("dialogs.extractShowFiles")}</Text>
                </View>
              </View>
            </If>
          }
        >
          <View class="gap-2">
            <Text class="text-xs text-muted-foreground">
              {(() => {
                const dlg = singleDialog();
                return dlg?.kind === "archivePassword" ? dlg.archiveName : "";
              })()}
            </Text>
            <Field
              ref={(r) => (passwordInput = r)}
              label={t("dialogs.passwordLabel")}
              placeholder={t("dialogs.passwordPlaceholder")}
              value={password()}
              onChange={(v) => {
                password.set(v);
                if (error()) error.set(null);
              }}
              error={error()}
              masked
              returnKeyType="done"
              onSubmit={submit}
              testID="dialog-password-input"
            />
          </View>
        </If>
      </View>
    </Dialog>
  );
}
