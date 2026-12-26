import { Button, CompactButton } from "../../ui/Button";
import { SearchField } from "../../ui/SearchField";
import { panelStyle, rowShape } from "../../ui/chrome";
// Customizable keyboard shortcuts settings section with key recording, conflict resolution, and reset controls.
import { cleanup, signal, View } from "nsh";
import { t } from "../../i18n";
import {
  customizedShortcutCount,
  formatModifierPreview,
  formatShortcutLabel,
  getShortcutDefinition,
  isShortcutCustomized,
  validateRecordedShortcut,
  previewSpaceQuickLook,
  resetAllShortcuts,
  resetShortcut,
  setShortcutKey,
  setShortcutRecording,
  SHORTCUT_DEFINITIONS,
  SHORTCUT_GROUPS,
  shortcutKey,
  shortcutLabel,
  shortcutRecording,
  type ShortcutActionId,
  type ShortcutDefinition,
} from "../../store";
import { ShortcutInput, Badge, Icon, IconButton, Text } from "../../ui";
import { SETTINGS_KEYWORDS, type ShowCardFn } from "./settingsShared";

type ShortcutFeedback =
  | {
      kind: "conflict";
      actionId: ShortcutActionId;
      keystroke: string;
      label: string;
      conflictId: ShortcutActionId;
    }
  | {
      kind: "error";
      actionId: ShortcutActionId;
      message: string;
    };

const BUILTIN_SHORTCUT_ROWS: { keys: () => string; action: () => string }[] = [
  { keys: () => "↑ / ↓ / ← / → / Shift+↑↓", action: () => t("settings.shortcuts.builtinKeyboardNav") },
  { keys: () => "Home / End", action: () => t("settings.shortcuts.builtinHomeEnd") },
  { keys: () => "Enter / Backspace", action: () => t("settings.shortcuts.builtinOpenUp") },
  { keys: () => "Tab", action: () => t("settings.shortcuts.builtinSwitchPane") },
  { keys: () => "Esc", action: () => t("settings.shortcuts.builtinEscape") },
  { keys: () => "Ctrl+Click / Shift+Click", action: () => t("settings.shortcuts.builtinMultiSelect") },
  { keys: () => t("settings.shortcuts.builtinMouseSideKeys"), action: () => t("settings.shortcuts.builtinMouseSide") },
  { keys: () => t("settings.shortcuts.builtinCtrlWheelKeys"), action: () => t("settings.shortcuts.builtinCtrlWheel") },
  { keys: () => t("settings.shortcuts.builtinTabMouseKeys"), action: () => t("settings.shortcuts.builtinTabMouse") },
];

export function SettingsShortcutsSection(props: { showCard: ShowCardFn }) {
  const filterQuery = signal("");
  const modifierPreview = signal("");
  const feedback = signal<ShortcutFeedback | null>(null);

  cleanup(() => {
    if (shortcutRecording() !== null) {
      queueMicrotask(() => setShortcutRecording(null));
    }
  });

  const stopRecording = () => {
    setShortcutRecording(null);
    modifierPreview.set("");
    if (feedback()?.kind === "error") feedback.set(null);
  };

  const commitRecordedKeystroke = (id: ShortcutActionId, keystroke: string) => {
    modifierPreview.set("");
    if (keystroke === shortcutKey(id)) {
      feedback.set(null);
      stopRecording();
      return;
    }
    const res = setShortcutKey(id, keystroke);
    if (res.ok) {
      feedback.set(null);
      stopRecording();
    } else {
      stopRecording();
      feedback.set({
        kind: "conflict",
        actionId: id,
        keystroke,
        label: formatShortcutLabel(keystroke),
        conflictId: res.conflictId,
      });
    }
  };

  const record = (id: ShortcutActionId, value: string) => {
    if (!value || shortcutRecording() !== id) return;
    const parsed = validateRecordedShortcut(value);
    modifierPreview.set("");
    if (parsed.kind === "ok") {
      commitRecordedKeystroke(id, parsed.keystroke);
      return;
    }
    const message = parsed.kind === "reserved"
      ? t("settings.shortcuts.errorReserved", { key: parsed.label })
      : parsed.kind === "needs-modifier"
        ? t("settings.shortcuts.errorNeedsModifier", { key: parsed.keyLabel })
        : t("settings.shortcuts.errorUnsupported");
    feedback.set({ kind: "error", actionId: id, message });
  };

  const startRecording = (id: ShortcutActionId) => {
    feedback.set(null);
    modifierPreview.set("");
    setShortcutRecording(id);
  };

  const handleClear = (id: ShortcutActionId) => {
    if (shortcutRecording() === id) stopRecording();
    if (feedback()?.actionId === id) feedback.set(null);
    setShortcutKey(id, null);
  };

  const handleResetOne = (id: ShortcutActionId) => {
    if (shortcutRecording() === id) stopRecording();
    if (feedback()?.actionId === id) feedback.set(null);
    resetShortcut(id);
  };

  const handleResetAll = () => {
    stopRecording();
    feedback.set(null);
    resetAllShortcuts();
  };

  const matchesShortcutFilter = (def: ShortcutDefinition): boolean => {
    const q = filterQuery().trim().toLowerCase();
    if (!q) return true;
    const label = t(def.labelKey).toLowerCase();
    const desc = t(def.descKey).toLowerCase();
    const current = (shortcutLabel(def.id) ?? "").toLowerCase();
    const stroke = (shortcutKey(def.id) ?? "").toLowerCase();
    return label.includes(q) || desc.includes(q) || current.includes(q) || stroke.includes(q);
  };

  const visibleGroups = () =>
    SHORTCUT_GROUPS.map((group) => ({
      group,
      items: SHORTCUT_DEFINITIONS.filter((d) => d.group === group.id && matchesShortcutFilter(d)),
    })).filter((entry) => entry.items.length > 0);

  return (
    <If when={props.showCard("shortcuts", SETTINGS_KEYWORDS.shortcuts)}>
      <View testID="settings-shortcuts-section" class="gap-5">
        {/* Top Toolbar: Inline Filter + Customized Count + Reset All */}
        <View style={panelStyle("card")} class="flex-row flex-wrap items-center justify-between gap-3 border px-4 py-3">
          <View class="min-w-[200px] flex-1">
            <SearchField
              testID="shortcuts-filter-input"
              value={filterQuery()}
              onChange={(val) => {
                filterQuery.set(val);
                if (shortcutRecording()) stopRecording();
              }}
              onClear={() => filterQuery.set("")}
              placeholder={t("settings.shortcuts.filterPlaceholder")}
              clearLabel={t("settings.shortcuts.clearFilter")}
            />
          </View>

          <View class="flex-row items-center gap-2">
            <If when={customizedShortcutCount() > 0}>
              <Badge
                label={t("settings.shortcuts.modifiedCount", {
                  count: customizedShortcutCount(),
                })}
                tone="default"
              />
            </If>
            <CompactButton
              testID="shortcuts-reset-all-btn"
              accessibilityLabel={t("settings.shortcuts.resetAll")}
              disabled={customizedShortcutCount() === 0}
              onPress={handleResetAll}
              class="h-8 flex-row items-center gap-1.5 border px-3"
            >
              <Icon name="rotate-ccw" size={12} tone="muted" class="shrink-0" />
              <Text variant="setting" class="text-foreground">
                {t("settings.shortcuts.resetAll")}
              </Text>
            </CompactButton>
          </View>
        </View>

        {/* Recording Hint Banner */}
        <If when={shortcutRecording() !== null}>
          <View
            testID="shortcuts-recording-banner"
            style={rowShape()}
            class="flex-row items-center justify-between gap-3 border border-primary/40 bg-accent/70 px-3.5 py-2"
          >
            <View class="flex-1 flex-row items-center gap-2">
              <Icon name="keyboard" size={14} tone="primary" class="shrink-0" />
              <Text class="flex-1 text-foreground">
                {t("settings.shortcuts.recordingHint", {
                  action: t(getShortcutDefinition(shortcutRecording()!).labelKey),
                })}
              </Text>
            </View>
            <CompactButton
              accessibilityLabel={t("common.cancel")}
              onPress={stopRecording}
              class="h-6 border px-2"
            >
              <Text variant="control" class="font-medium text-foreground">{t("common.cancel")}</Text>
            </CompactButton>
          </View>
        </If>

        {/* Grouped Editable Shortcut Rows */}
        <If
          when={visibleGroups().length > 0}
          else={
            <View style={panelStyle("card")} class="items-center justify-center gap-1.5 border py-10 px-4">
              <Icon name="search" size={18} tone="muted" />
              <Text variant="setting" class="text-foreground">
                {t("settings.shortcuts.noMatching")}
              </Text>
            </View>
          }
        >
          <Each of={visibleGroups()} key={(g) => g.group.id}>
            {(entry) => (
              <View class="gap-2.5">
                <Text variant="section" class="text-foreground">
                  {t(entry().group.titleKey)}
                </Text>
                <View
                  testID={`shortcuts-group-${entry().group.id}`}
                  style={panelStyle("card")}
                  class="overflow-hidden border"
                >
                  <Each of={entry().items} key={(item) => item.id}>
                    {(item, idx) => {
                      const def = item();
                      const isLast = () => idx() === entry().items.length - 1;
                      const isRecording = () => shortcutRecording() === def.id;
                      const currentStroke = () => shortcutKey(def.id);
                      const currentLabel = () => shortcutLabel(def.id);
                      const customized = () => isShortcutCustomized(def.id);
                      const shortcutFeedback = () => {
                        const fb = feedback();
                        return fb && fb.actionId === def.id ? fb : null;
                      };
                      const spacePreviewDisabledNote = () =>
                        def.id === "quickLook" &&
                        currentStroke() === "space" &&
                        !previewSpaceQuickLook();

                      return (
                        <View
                          testID={`shortcut-row-${def.id}`}
                          class={`px-4 py-3 ${isLast() ? "" : "border-b border-border/70"}`}
                        >
                          <View class="flex-row items-center justify-between gap-3">
                            {/* Left: Icon + Action Name + Description */}
                            <View class="min-w-0 flex-1 flex-row items-center gap-3">
                              <Icon name={def.icon} size={15} tone="muted" class="shrink-0" />
                              <View class="min-w-0 flex-1 gap-0.5">
                                <View class="flex-row items-center gap-1.5">
                                  <Text variant="setting" class="text-foreground">
                                    {t(def.labelKey)}
                                  </Text>
                                  <If when={customized()}>
                                    <Badge
                                      label={t("settings.shortcuts.modifiedBadge")}
                                      tone="default"
                                    />
                                  </If>
                                </View>
                                <Text variant="detail" class="leading-relaxed text-muted-foreground">
                                  {t(def.descKey)}
                                </Text>
                                <If when={spacePreviewDisabledNote()}>
                                  <Text variant="caption" class="text-warning">
                                    {t("settings.shortcuts.quickLookDisabledNote")}
                                  </Text>
                                </If>
                              </View>
                            </View>

                            {/* Right: Keycap Recorder + Reset / Clear Controls */}
                            <View class="shrink-0 flex-row items-center gap-1.5">
                              <If
                                when={isRecording()}
                                else={
                                  <CompactButton
                                    testID={`shortcut-edit-${def.id}`}
                                    accessibilityLabel={t("settings.shortcuts.editA11y", {
                                      action: t(def.labelKey),
                                      key: currentLabel() ?? t("settings.shortcuts.unbound"),
                                    })}
                                    onPress={() => startRecording(def.id)}
                                    class="h-7 min-w-[84px] flex-row items-center justify-center border px-2.5"
                                  >
                                    <Text
                                      variant="control" class={`font-medium ${
                                        currentLabel()
                                          ? "text-foreground"
                                          : "text-muted-foreground"
                                      }`}
                                    >
                                      {currentLabel() ?? t("settings.shortcuts.unbound")}
                                    </Text>
                                  </CompactButton>
                                }
                              >
                                <View
                                  onKeyDown={(e) => {
                                    if (!isRecording() || e.repeat) return;
                                    const m = e.modifiers;
                                    modifierPreview.set(formatModifierPreview(m));
                                    // ShortcutInput treats both bare keys as clear. Here they
                                    // are assignable, and clearing has its own button.
                                    if (m.control || m.platform || m.alt || m.shift) return;
                                    const key = e.key.toLowerCase();
                                    if (key === "escape") stopRecording();
                                    if (key === "delete" || key === "backspace") record(def.id, key);
                                  }}
                                  onKeyUp={(e) => {
                                    if (isRecording()) modifierPreview.set(formatModifierPreview(e.modifiers));
                                  }}
                                >
                                  <ShortcutInput
                                    testID={`shortcut-capture-${def.id}`}
                                    accessibilityLabel={t("settings.shortcuts.pressKeysA11y", {
                                      action: t(def.labelKey),
                                    })}
                                    focusable
                                    value=""
                                    placeholder={modifierPreview()
                                      ? `${modifierPreview()}+…`
                                      : t("settings.shortcuts.pressKeys")}
                                    ref={(r) => {
                                      if (r) setTimeout(() => { if (isRecording()) r.focus(); }, 0);
                                    }}
                                    onBlur={() => { if (isRecording()) stopRecording(); }}
                                    onValueChange={(value) => record(def.id, value)}
                                    class="h-7 min-w-[120px] flex-row items-center justify-center px-2.5 font-semibold"
                                  />
                                </View>
                              </If>

                              <If when={customized()}>
                                <IconButton
                                  icon="rotate-ccw"
                                  size="xs"
                                  testID={`shortcut-reset-${def.id}`}
                                  accessibilityLabel={t("settings.shortcuts.resetOneA11y", {
                                    action: t(def.labelKey),
                                  })}
                                  tooltip={t("settings.shortcuts.resetOne")}
                                  onPress={() => handleResetOne(def.id)}
                                  class="size-7"
                                />
                              </If>
                              <If when={currentStroke() !== null}>
                                <IconButton
                                  icon="x"
                                  size="xs"
                                  testID={`shortcut-clear-${def.id}`}
                                  accessibilityLabel={t("settings.shortcuts.clearOneA11y", {
                                    action: t(def.labelKey),
                                  })}
                                  tooltip={t("settings.shortcuts.clearOne")}
                                  onPress={() => handleClear(def.id)}
                                  class="size-7"
                                />
                              </If>
                            </View>
                          </View>

                          {/* Inline Conflict / Error Feedback Bar */}
                          <If when={shortcutFeedback() !== null}>
                            {() => {
                              const fb = () => shortcutFeedback()!;
                              return (
                                <If
                                  when={fb().kind === "conflict"}
                                  else={
                                    <View
                                      testID={`shortcut-error-${def.id}`}
                                      style={rowShape()}
                                      class="mt-2 flex-row items-center gap-2 border border-destructive/30 bg-destructive/10 px-3 py-1.5"
                                    >
                                      <Icon
                                        name="alert-circle"
                                        size={13}
                                        tone="destructive"
                                        class="shrink-0"
                                      />
                                      <Text variant="detail" class="flex-1 text-destructive">
                                        {fb().kind === "error" ? (fb() as { message: string }).message : ""}
                                      </Text>
                                    </View>
                                  }
                                >
                                  <View
                                    testID={`shortcut-conflict-${def.id}`}
                                    style={rowShape()}
                                    class="mt-2 flex-row flex-wrap items-center justify-between gap-2 border border-warning/40 bg-warning/10 px-3 py-2"
                                  >
                                    <View class="min-w-0 flex-1 flex-row items-center gap-2">
                                      <Icon
                                        name="alert-circle"
                                        size={13}
                                        tone="warning"
                                        class="shrink-0"
                                      />
                                      <Text class="flex-1 text-foreground">
                                        {fb().kind === "conflict"
                                          ? t("settings.shortcuts.conflictMessage", {
                                              key: (fb() as { label: string }).label,
                                              action: t(
                                                getShortcutDefinition(
                                                  (fb() as { conflictId: ShortcutActionId }).conflictId,
                                                ).labelKey,
                                              ),
                                            })
                                          : ""}
                                      </Text>
                                    </View>
                                    <View class="shrink-0 flex-row items-center gap-1.5">
                                      <Button
                                        testID={`shortcut-conflict-replace-${def.id}`}
                                        accessibilityLabel={t("settings.shortcuts.conflictReplace")}
                                        onPress={() => {
                                          const cur = shortcutFeedback();
                                          if (cur?.kind === "conflict") {
                                            setShortcutKey(def.id, cur.keystroke, {
                                              replaceConflict: true,
                                            });
                                            feedback.set(null);
                                          }
                                        }}
                                        size="xs"
                                        variant="primary"
                                        class="px-2.5"
                                        label={t("settings.shortcuts.conflictReplace")}
                                      />
                                      <CompactButton
                                        testID={`shortcut-conflict-cancel-${def.id}`}
                                        accessibilityLabel={t("common.cancel")}
                                        onPress={() => feedback.set(null)}
                                        class="h-6 border px-2.5"
                                      >
                                        <Text variant="control" class="font-medium text-foreground">
                                          {t("common.cancel")}
                                        </Text>
                                      </CompactButton>
                                    </View>
                                  </View>
                                </If>
                              );
                            }}
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </View>
            )}
          </Each>
        </If>

        {/* Built-in Fixed Navigation & Pointer Interactions Reference */}
        <If when={filterQuery().trim().length === 0}>
          <View class="gap-2.5">
            <View class="gap-0.5">
              <Text variant="section" class="text-foreground">
                {t("settings.shortcuts.builtinTitle")}
              </Text>
              <Text variant="detail" class="text-muted-foreground">
                {t("settings.shortcuts.builtinDesc")}
              </Text>
            </View>
            <View
              testID="shortcuts-builtin-group"
              style={panelStyle("card")}
              class="overflow-hidden border px-4 py-2"
            >
              <Each of={BUILTIN_SHORTCUT_ROWS} key={(row) => row.keys()}>
                {(row, idx) => (
                  <View
                    class={`flex-row items-center justify-between gap-4 py-2 ${
                      idx() === BUILTIN_SHORTCUT_ROWS.length - 1
                        ? ""
                        : "border-b border-border/50"
                    }`}
                  >
                    <Text class="flex-1 text-foreground">{row().action()}</Text>
                    <Badge label={row().keys()} />
                  </View>
                )}
              </Each>
            </View>
          </View>
        </If>
      </View>
    </If>
  );
}
