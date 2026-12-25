import { CompactButton } from "../ui/Button";
import { containerShape, rowShape } from "../ui/chrome";
import { computed, linkedSignal, Scroll, View } from "nsh";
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
import { Switch, Badge, Button, Dialog, Field, Icon, Text } from "../ui";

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
    <CompactButton
      selected={props.selected}
      testID={props.testID}
      accessibilityLabel={props.label}
      onPress={props.onPress}
      class="h-7 flex-1 items-center justify-center border px-2"
    >
      <Text
        class={`truncate ${
          props.selected ? "font-semibold text-foreground" : "text-muted-foreground"
        }`}
      >
        {props.label}
      </Text>
    </CompactButton>
  );
}

/** Multi-select batch rename dialog with Find/Replace, Prefix/Suffix, Numbering, Case/Extension, and live preview. */
export function BatchRenameDialog() {
  const batchDialog = () => {
    const dlg = activeDialog();
    return dlg?.kind === "batchRename" ? dlg : null;
  };
  const sessionEntries = () => batchDialog()?.entries ?? null;

  const mode = linkedSignal<BatchRenameMode>(() => {
    void sessionEntries();
    return "replace";
  });
  const find = linkedSignal(() => {
    void sessionEntries();
    return "";
  });
  const replace = linkedSignal(() => {
    void sessionEntries();
    return "";
  });
  const caseSensitive = linkedSignal(() => {
    void sessionEntries();
    return false;
  });
  const includeExtension = linkedSignal(() => {
    void sessionEntries();
    return false;
  });
  const prefix = linkedSignal(() => {
    void sessionEntries();
    return "";
  });
  const suffix = linkedSignal(() => {
    void sessionEntries();
    return "";
  });
  const baseName = linkedSignal(() => {
    void sessionEntries();
    return "";
  });
  const startNumberText = linkedSignal(() => {
    void sessionEntries();
    return "1";
  });
  const padDigits = linkedSignal(() => {
    void sessionEntries();
    return 2;
  });
  const numberPosition = linkedSignal<"suffix" | "prefix">(() => {
    void sessionEntries();
    return "suffix";
  });
  const separator = linkedSignal(() => {
    void sessionEntries();
    return "_";
  });
  const caseTransform = linkedSignal<CaseTransform>(() => {
    void sessionEntries();
    return "lower";
  });
  const newExtension = linkedSignal(() => {
    void sessionEntries();
    return "";
  });
  const submitError = linkedSignal<string | null>(() => {
    void sessionEntries();
    return null;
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
      width={580}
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
                <Switch size="sm"
                  checked={caseSensitive()}
                  onCheckedChange={(checked) => caseSensitive.set(checked)}
                  accessibilityLabel={t("batchRename.matchCaseA11y")}
                />
                <Text variant="detail" class="text-muted-foreground">{t("batchRename.matchCase")}</Text>
              </View>
              <View class="flex-row items-center gap-2">
                <Switch size="sm"
                  checked={includeExtension()}
                  onCheckedChange={(checked) => includeExtension.set(checked)}
                  accessibilityLabel={t("batchRename.includeExtA11y")}
                />
                <Text variant="detail" class="text-muted-foreground">{t("batchRename.includeExt")}</Text>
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
                <Text variant="detail" class="font-medium text-muted-foreground">{t("batchRename.padding")}</Text>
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
                <Text variant="detail" class="font-medium text-muted-foreground">{t("batchRename.position")}</Text>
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
              <Text variant="detail" class="font-medium text-muted-foreground">{t("batchRename.separator")}</Text>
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
              <Text variant="detail" class="font-medium text-muted-foreground">{t("batchRename.nameCasing")}</Text>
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
            <Text variant="detail" class="font-medium text-muted-foreground">{t("common.preview")}</Text>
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
          <Scroll style={containerShape()} class="max-h-52 border border-border bg-muted/30">
            <View class="p-1.5 gap-1">
              <Each of={plan().items} key={(item) => item.entry.path}>
                {(item) => {
                  const status = () => item().status;
                  const isError = () => status() === "conflict" || status() === "invalid";
                  const isReady = () => status() === "ready";
                  return (
                    <View
                      style={rowShape()}
                      class={`flex-row items-center gap-2 px-2 py-1 ${
                        isError() ? "bg-destructive/10" : isReady() ? "bg-card" : ""
                      }`}
                    >
                      <Text variant="detail" class="flex-1 truncate text-muted-foreground">
                        {item().originalName}
                      </Text>
                      <Icon
                        name="arrow-right"
                        size={12}
                        tone={isError() ? "destructive" : isReady() ? "primary" : "muted"}
                      />
                      <View class="flex-1 min-w-0 flex-row items-center justify-end gap-1.5">
                        <Text
                          variant="detail" class={`truncate ${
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
                            <Text variant="caption" class="shrink-0 text-destructive">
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
          {(err) => <Text variant="detail" class="text-destructive">{err()}</Text>}
        </If>
      </View>
    </Dialog>
  );
}
