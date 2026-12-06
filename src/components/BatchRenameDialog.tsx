import { computed, effect, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Switch } from "nsh/base";
import type { FileEntry } from "explorer-fs";
import {
  computeBatchRenamePlan,
  type BatchRenameMode,
  type CaseTransform,
} from "../batchRename";
import { t } from "../i18n";
import {
  activeDialog,
  batchRenameEntries,
  closeDialog,
  rawEntries,
} from "../store";
import { Badge, Button, Dialog, Field, Icon, MOTION_CLASSES } from "../ui";

const MODE_TABS: { id: BatchRenameMode; label: () => string; testID: string }[] = [
  { id: "replace", label: () => t("batchRename.modeReplace"), testID: "batch-mode-replace" },
  { id: "affix", label: () => t("batchRename.modeAffix"), testID: "batch-mode-affix" },
  { id: "number", label: () => t("batchRename.modeNumber"), testID: "batch-mode-number" },
  { id: "case", label: () => t("batchRename.modeCase"), testID: "batch-mode-case" },
];

const CASE_OPTIONS: { id: CaseTransform; label: () => string }[] = [
  { id: "keep", label: () => t("batchRename.caseKeep") },
  { id: "lower", label: () => t("batchRename.caseLower") },
  { id: "upper", label: () => t("batchRename.caseUpper") },
  { id: "title", label: () => t("batchRename.caseTitle") },
  { id: "kebab", label: () => t("batchRename.caseKebab") },
  { id: "snake", label: () => t("batchRename.caseSnake") },
];

const SEPARATOR_OPTIONS: { id: string; label: () => string }[] = [
  { id: "_", label: () => t("batchRename.sepUnderscore") },
  { id: "-", label: () => t("batchRename.sepDash") },
  { id: " ", label: () => t("batchRename.sepSpace") },
  { id: "", label: () => t("batchRename.sepNone") },
];

function MiniChip(props: {
  label: string;
  selected: boolean;
  testID?: string;
  onPress: () => void;
}) {
  return (
    <BaseButton
      selected={props.selected}
      testID={props.testID}
      accessibilityLabel={props.label}
      onPress={props.onPress}
      class={`h-7 flex-1 items-center justify-center rounded-(--radius) border px-2 focus-visible:outline-2 focus-visible:outline-ring ${
        props.selected
          ? "border-primary bg-accent"
          : "border-border bg-card hover:bg-muted"
      } ${MOTION_CLASSES.hoverWash}`}
    >
      <Text
        class={`truncate text-xs ${
          props.selected ? "font-semibold text-foreground" : "text-muted-foreground"
        }`}
      >
        {props.label}
      </Text>
    </BaseButton>
  );
}

/** Multi-select batch rename dialog with Find/Replace, Prefix/Suffix, Numbering, Case/Extension, and live preview. */
export function BatchRenameDialog() {
  const mode = signal<BatchRenameMode>("replace");
  const find = signal("");
  const replace = signal("");
  const caseSensitive = signal(false);
  const includeExtension = signal(false);
  const prefix = signal("");
  const suffix = signal("");
  const baseName = signal("");
  const startNumberText = signal("1");
  const padDigits = signal(2);
  const numberPosition = signal<"suffix" | "prefix">("suffix");
  const separator = signal("_");
  const caseTransform = signal<CaseTransform>("lower");
  const newExtension = signal("");
  const submitError = signal<string | null>(null);

  const batchDialog = () => {
    const dlg = activeDialog();
    return dlg?.kind === "batchRename" ? dlg : null;
  };

  let prevEntries: FileEntry[] | null = null;
  effect(() => {
    const dlg = batchDialog();
    const curEntries = dlg?.entries ?? null;
    if (curEntries === prevEntries) return;
    prevEntries = curEntries;
    submitError.set(null);
    if (!curEntries) return;
    mode.set("replace");
    find.set("");
    replace.set("");
    caseSensitive.set(false);
    includeExtension.set(false);
    prefix.set("");
    suffix.set("");
    baseName.set("");
    startNumberText.set("1");
    padDigits.set(2);
    numberPosition.set("suffix");
    separator.set("_");
    caseTransform.set("lower");
    newExtension.set("");
  });

  const plan = computed(() => {
    const dlg = batchDialog();
    if (!dlg) return { items: [], changedCount: 0, errorCount: 0 };
    const parsedStart = Number.parseInt(startNumberText(), 10);
    const siblings = rawEntries().map((e) => e.name);
    return computeBatchRenamePlan(
      dlg.entries,
      {
        mode: mode(),
        find: find(),
        replace: replace(),
        caseSensitive: caseSensitive(),
        includeExtension: includeExtension(),
        prefix: prefix(),
        suffix: suffix(),
        baseName: baseName(),
        startNumber: Number.isFinite(parsedStart) && parsedStart >= 0 ? parsedStart : 1,
        padDigits: padDigits(),
        numberPosition: numberPosition(),
        separator: separator(),
        caseTransform: caseTransform(),
        newExtension: newExtension(),
      },
      siblings,
    );
  });

  const canSubmit = () => {
    const p = plan();
    return p.changedCount > 0 && p.errorCount === 0;
  };

  const submit = () => {
    const p = plan();
    if (p.changedCount === 0 || p.errorCount > 0) return;
    const err = batchRenameEntries(
      p.items.map((item) => ({ entry: item.entry, newName: item.nextName })),
    );
    if (err) submitError.set(err);
  };

  const count = () => batchDialog()?.entries.length ?? 0;

  return (
    <Dialog
      open={batchDialog() !== null}
      onOpenChange={(open) => {
        if (!open) closeDialog();
      }}
      title={t("batchRename.title", { count: count() })}
      description={t("batchRename.description")}
      class="w-[580px]"
      testID="batch-rename-dialog"
      footer={
        <>
          <Button
            label={t("common.cancel")}
            variant="secondary"
            size="md"
            testID="batch-rename-cancel"
            onPress={closeDialog}
          />
          <Button
            label={
              plan().changedCount > 0
                ? plan().changedCount === 1
                  ? t("batchRename.renameOne")
                  : t("batchRename.renameMany", { count: plan().changedCount })
                : t("common.rename")
            }
            variant="primary"
            size="md"
            disabled={!canSubmit()}
            testID="batch-rename-submit"
            onPress={submit}
          />
        </>
      }
    >
      <View class="gap-3">
        {/* Mode Tabs */}
        <View class="flex-row gap-1.5">
          <Each of={MODE_TABS} key={(t) => t.id}>
            {(tab) => (
              <MiniChip
                label={tab().label()}
                selected={mode() === tab().id}
                testID={tab().testID}
                onPress={() => {
                  mode.set(tab().id);
                  submitError.set(null);
                }}
              />
            )}
          </Each>
        </View>

        {/* Replace Controls */}
        <If when={mode() === "replace"}>
          <View class="gap-2.5">
            <View class="flex-row gap-2.5">
              <View class="flex-1">
                <Field
                  label={t("batchRename.find")}
                  value={find()}
                  onChange={(v) => {
                    find.set(v);
                    submitError.set(null);
                  }}
                  placeholder={t("batchRename.findPlaceholder")}
                  testID="batch-find-input"
                  onSubmit={submit}
                />
              </View>
              <View class="flex-1">
                <Field
                  label={t("batchRename.replaceWith")}
                  value={replace()}
                  onChange={(v) => {
                    replace.set(v);
                    submitError.set(null);
                  }}
                  placeholder={t("batchRename.replacePlaceholder")}
                  testID="batch-replace-input"
                  onSubmit={submit}
                />
              </View>
            </View>
            <View class="flex-row items-center gap-5">
              <View class="flex-row items-center gap-2">
                <Switch
                  checked={caseSensitive()}
                  onChange={({ checked }) => caseSensitive.set(checked)}
                  accessibilityLabel={t("batchRename.matchCaseA11y")}
                  trackClass="w-9 rounded-full bg-muted p-0.5 transition-colors checked:bg-primary"
                  thumbClass="size-3.5 rounded-full bg-card shadow-xs transition-transform checked:translate-x-4.5"
                />
                <Text class="text-xs text-muted-foreground">{t("batchRename.matchCase")}</Text>
              </View>
              <View class="flex-row items-center gap-2">
                <Switch
                  checked={includeExtension()}
                  onChange={({ checked }) => includeExtension.set(checked)}
                  accessibilityLabel={t("batchRename.includeExtA11y")}
                  trackClass="w-9 rounded-full bg-muted p-0.5 transition-colors checked:bg-primary"
                  thumbClass="size-3.5 rounded-full bg-card shadow-xs transition-transform checked:translate-x-4.5"
                />
                <Text class="text-xs text-muted-foreground">{t("batchRename.includeExt")}</Text>
              </View>
            </View>
          </View>
        </If>

        {/* Prefix / Suffix Controls */}
        <If when={mode() === "affix"}>
          <View class="flex-row gap-2.5">
            <View class="flex-1">
              <Field
                label={t("batchRename.prefix")}
                value={prefix()}
                onChange={(v) => {
                  prefix.set(v);
                  submitError.set(null);
                }}
                placeholder={t("batchRename.prefixPlaceholder")}
                testID="batch-prefix-input"
                onSubmit={submit}
              />
            </View>
            <View class="flex-1">
              <Field
                label={t("batchRename.suffix")}
                value={suffix()}
                onChange={(v) => {
                  suffix.set(v);
                  submitError.set(null);
                }}
                placeholder={t("batchRename.suffixPlaceholder")}
                testID="batch-suffix-input"
                onSubmit={submit}
              />
            </View>
          </View>
        </If>

        {/* Numbering Controls */}
        <If when={mode() === "number"}>
          <View class="gap-2.5">
            <View class="flex-row gap-2.5">
              <View class="flex-1">
                <Field
                  label={t("batchRename.baseName")}
                  value={baseName()}
                  onChange={(v) => {
                    baseName.set(v);
                    submitError.set(null);
                  }}
                  placeholder={t("batchRename.baseNamePlaceholder")}
                  testID="batch-base-input"
                  onSubmit={submit}
                />
              </View>
              <View class="w-28">
                <Field
                  label={t("batchRename.startAt")}
                  value={startNumberText()}
                  onChange={(v) => {
                    startNumberText.set(v);
                    submitError.set(null);
                  }}
                  placeholder="1"
                  testID="batch-start-input"
                  onSubmit={submit}
                />
              </View>
            </View>
            <View class="flex-row items-center gap-3">
              <View class="flex-1 gap-1">
                <Text class="text-xs font-medium text-muted-foreground">{t("batchRename.padding")}</Text>
                <View class="flex-row gap-1">
                  <Each of={[1, 2, 3, 4]} key={(d) => String(d)}>
                    {(d) => (
                      <MiniChip
                        label={t("batchRename.digits", { count: d() })}
                        selected={padDigits() === d()}
                        onPress={() => padDigits.set(d())}
                      />
                    )}
                  </Each>
                </View>
              </View>
              <View class="w-40 gap-1">
                <Text class="text-xs font-medium text-muted-foreground">{t("batchRename.position")}</Text>
                <View class="flex-row gap-1">
                  <MiniChip
                    label={t("batchRename.suffix")}
                    selected={numberPosition() === "suffix"}
                    onPress={() => numberPosition.set("suffix")}
                  />
                  <MiniChip
                    label={t("batchRename.prefix")}
                    selected={numberPosition() === "prefix"}
                    onPress={() => numberPosition.set("prefix")}
                  />
                </View>
              </View>
            </View>
            <View class="gap-1">
              <Text class="text-xs font-medium text-muted-foreground">{t("batchRename.separator")}</Text>
              <View class="flex-row gap-1">
                <Each of={SEPARATOR_OPTIONS} key={(s) => s.id}>
                  {(sep) => (
                    <MiniChip
                      label={sep().label()}
                      selected={separator() === sep().id}
                      onPress={() => separator.set(sep().id)}
                    />
                  )}
                </Each>
              </View>
            </View>
          </View>
        </If>

        {/* Case & Extension Controls */}
        <If when={mode() === "case"}>
          <View class="gap-2.5">
            <View class="gap-1">
              <Text class="text-xs font-medium text-muted-foreground">{t("batchRename.nameCasing")}</Text>
              <View class="flex-row flex-wrap gap-1.5">
                <Each of={CASE_OPTIONS} key={(c) => c.id}>
                  {(opt) => (
                    <MiniChip
                      label={opt().label()}
                      selected={caseTransform() === opt().id}
                      onPress={() => caseTransform.set(opt().id)}
                    />
                  )}
                </Each>
              </View>
            </View>
            <Field
              label={t("batchRename.newExtension")}
              value={newExtension()}
              onChange={(v) => {
                newExtension.set(v);
                submitError.set(null);
              }}
              placeholder={t("batchRename.newExtensionPlaceholder")}
              testID="batch-ext-input"
              onSubmit={submit}
            />
          </View>
        </If>

        {/* Live Preview */}
        <View class="gap-1.5">
          <View class="flex-row items-center justify-between">
            <Text class="text-xs font-medium text-muted-foreground">{t("common.preview")}</Text>
            <Badge
              label={
                plan().errorCount > 0
                  ? plan().errorCount === 1
                    ? t("batchRename.issueOne")
                    : t("batchRename.issueMany", { count: plan().errorCount })
                  : t("batchRename.changedOf", { changed: plan().changedCount, total: count() })
              }
            />
          </View>
          <Scroll class="max-h-52 rounded-lg border border-border bg-muted/30">
            <View class="p-1.5 gap-1">
              <Each of={plan().items} key={(item) => item.entry.path}>
                {(item) => {
                  const status = () => item().status;
                  const isError = () => status() === "conflict" || status() === "invalid";
                  const isReady = () => status() === "ready";
                  return (
                    <View
                      class={`flex-row items-center gap-2 rounded-md px-2 py-1 ${
                        isError() ? "bg-destructive/10" : isReady() ? "bg-card" : ""
                      }`}
                    >
                      <Text class="flex-1 truncate text-xs text-muted-foreground">
                        {item().originalName}
                      </Text>
                      <Icon
                        name="arrow-right"
                        size={12}
                        tone={isError() ? "destructive" : isReady() ? "primary" : "muted"}
                      />
                      <View class="flex-1 min-w-0 flex-row items-center justify-end gap-1.5">
                        <Text
                          class={`truncate text-xs ${
                            isError()
                              ? "font-medium text-destructive"
                              : isReady()
                                ? "font-medium text-foreground"
                                : "text-muted-foreground"
                          }`}
                        >
                          {item().nextName}
                        </Text>
                        <If when={item().reason}>
                          {(reason) => (
                            <Text class="shrink-0 text-[11px] text-destructive">
                              ({reason()})
                            </Text>
                          )}
                        </If>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </View>
          </Scroll>
        </View>

        <If when={submitError()}>
          {(err) => <Text class="text-xs text-destructive">{err()}</Text>}
        </If>
      </View>
    </Dialog>
  );
}
