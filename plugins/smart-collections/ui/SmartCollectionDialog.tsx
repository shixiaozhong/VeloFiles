import { extension } from "./plugin";
import { folderTitleFromPath } from "../../../sdk/format";
import {
  type SmartConditionField,
  SMART_OPS_BY_FIELD,
  parseConditionNumber,
  sizeInput,
  sizePatch,
  type SmartMatchMode,
  createDefaultCondition,
  defaultOpForField,
  nextConditionId,
  normalizeSmartCategory,
  SMART_COLLECTION_ICONS,
  smartCollectionDisplayName,
  sortConditionsSelectedFirst,
  type SmartCollectionDraft,
  type SmartCollectionIcon,
  type SmartCondition,
} from "../../../shared/rules/conditions";
import { t } from "./i18n";
import {
  addSmartQuickFolder,
  cancelDeleteSmartCollection,
  closeSmartCollectionDialog,
  createSmartCollection,
  deleteSmartCollection,
  getSmartCollection,
  pendingDeleteSmartCollection,
  removeSmartQuickFolder,
  smartCollectionDialog,
  smartCollectionsDefaultRecursive,
  smartCollectionsMaxDepth,
  smartQuickFolders,
  smartViewPath,
  updateSmartCollection,
  validateSmartCollectionDraft,
} from "./smartCollections";
// Visual editor dialog for creating and editing multi-directory Smart Collections (`smart://`).
import type { InputRef } from "nsh";
import { effect, Scroll, signal, untracked, View } from "nsh";
import { Button as BaseButton } from "nsh/base";

const FIELD_OPTIONS: readonly SmartConditionField[] = [
  "name",
  "extension",
  "category",
  "size",
  "modified",
  "entryType",
  "tag",
];

const CATEGORY_OPTIONS = [
  "image",
  "video",
  "audio",
  "document",
  "archive",
  "code",
  "executable",
  "folder",
  "file",
] as const;

const DEPTH_CHOICES = [1, 2, 3, 4] as const;

export function SmartCollectionDialog() {
  const name = signal("");
  const icon = signal<SmartCollectionIcon>("sparkles");
  const roots = signal<string[]>([]);
  const recursive = signal(true);
  const maxDepth = signal(4);
  const matchMode = signal<SmartMatchMode>("all");
  const selectConditions = signal(false);
  const conditions = signal<SmartCondition[]>([]);
  const error = signal<string | null>(null);
  let nameInput: InputRef | undefined;

  const quickFolders = () => {
    const allowed = new Set(["downloads", "desktop", "documents", "pictures", "videos"]);
    return extension.api.fs.quickAccess()
      .filter((item) => allowed.has(item.id))
      .map((item) => ({ ...item, label: extension.api.format.quickAccessLabel(item.id, item.label) }));
  };

  const customQuickFolders = () => {
    const norm = (p: string) => p.trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
    const builtinKeys = new Set(quickFolders().map((q) => norm(q.path)));
    return smartQuickFolders()
      .filter((p) => !builtinKeys.has(norm(p)))
      .map((path) => ({ path, label: folderTitleFromPath(path) || path }));
  };

  effect(() => {
    const dlg = smartCollectionDialog();
    error.set(null);
    if (!dlg) return;

    if (dlg.mode === "edit") {
      const existing = getSmartCollection(dlg.collectionId);
      if (!existing) {
        closeSmartCollectionDialog();
        return;
      }
      name.set(smartCollectionDisplayName(existing));
      icon.set(existing.icon);
      roots.set([...existing.roots]);
      recursive.set(existing.recursive);
      maxDepth.set(Math.min(4, Math.max(1, existing.maxDepth)));
      matchMode.set(existing.matchMode);
      selectConditions.set(Boolean(existing.selectConditions));
      const loaded =
        existing.conditions.length > 0
          ? existing.conditions.map((c) => ({ ...c }))
          : [createDefaultCondition("name")];
      conditions.set(existing.selectConditions ? sortConditionsSelectedFirst(loaded) : loaded);
    } else {
      const init = dlg.initial;
      const defaultDownloads =
        extension.api.fs.quickAccess().find((q) => q.id === "downloads")?.path ?? extension.api.fs.homeDirectory();
      name.set(init?.name ?? "");
      icon.set(init?.icon ?? "sparkles");
      roots.set(init?.roots && init.roots.length > 0 ? [...init.roots] : [defaultDownloads]);
      // Quick folders share the settings signal. Read defaults only when opening the draft.
      recursive.set(init?.recursive ?? untracked(smartCollectionsDefaultRecursive));
      maxDepth.set(Math.min(4, Math.max(1, init?.maxDepth ?? untracked(smartCollectionsMaxDepth))));
      matchMode.set(init?.matchMode ?? "all");
      selectConditions.set(Boolean(init?.selectConditions));
      const initialConds =
        init?.conditions && init.conditions.length > 0
          ? init.conditions.map((c) => ({ ...c, id: c.id || nextConditionId() }))
          : [createDefaultCondition("name")];
      conditions.set(
        init?.selectConditions ? sortConditionsSelectedFirst(initialConds) : initialConds,
      );
    }
    setTimeout(() => nameInput?.focus(), 0);
  });

  const isEdit = () => smartCollectionDialog()?.mode === "edit";

  const addRootPath = (dir: string) => {
    const trimmed = dir.trim();
    if (!trimmed) return;
    const norm = trimmed.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
    const exists = roots().some(
      (r) => r.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase() === norm,
    );
    if (!exists) {
      roots.update((list) => [...list, trimmed]);
      if (error()) error.set(null);
    }
  };

  const removeRootPath = (dir: string) => {
    roots.update((list) => list.filter((r) => r !== dir));
  };

  const pickRootFolder = async (saveQuick = false) => {
    const dialog = smartCollectionDialog();
    const picked = await extension.api.window.pickFolder(
      roots()[roots().length - 1] ?? extension.api.fs.homeDirectory(),
      saveQuick ? t("smartCollections.editor.pickQuickFolderTitle") : t("smartCollections.editor.pickFolderTitle"),
    );
    if (!picked || smartCollectionDialog() !== dialog) return;
    if (saveQuick) addSmartQuickFolder(picked);
    addRootPath(picked);
  };

  const updateCondition = (id: string, patch: Partial<SmartCondition>) => {
    conditions.update((list) => list.map((c) => (c.id === id ? { ...c, ...patch } : c)));
    if (error()) error.set(null);
  };

  const changeConditionField = (id: string, nextField: SmartConditionField) => {
    const fresh = createDefaultCondition(nextField);
    updateCondition(id, {
      field: nextField,
      op: defaultOpForField(nextField),
      value: fresh.value,
      numberValue: fresh.numberValue,
      sizeUnit: undefined,
      caseSensitive: fresh.caseSensitive,
    });
  };

  const removeCondition = (id: string) => {
    conditions.update((list) => list.filter((c) => c.id !== id));
    if (error()) error.set(null);
  };

  const addCondition = () => {
    const fresh: SmartCondition = { ...createDefaultCondition("name"), enabled: true };
    conditions.update((list) =>
      selectConditions() ? sortConditionsSelectedFirst([...list, fresh]) : [...list, fresh],
    );
  };

  const toggleSelectConditions = () => {
    const next = !selectConditions();
    selectConditions.set(next);
    if (next) {
      conditions.update(sortConditionsSelectedFirst);
    }
    if (error()) error.set(null);
  };

  const toggleConditionSelected = (id: string) => {
    conditions.update((list) => {
      const toggled = list.map((c) =>
        c.id === id ? { ...c, enabled: c.enabled === false ? true : false } : c,
      );
      return sortConditionsSelectedFirst(toggled);
    });
    if (error()) error.set(null);
  };

  const selectedConditionCount = () =>
    conditions().filter((c) => c.enabled !== false).length;

  const saving = signal(false);
  const handleSave = async () => {
    const dlg = smartCollectionDialog();
    if (!dlg || saving()) return;
    const draft: SmartCollectionDraft = {
      name: name(),
      icon: icon(),
      roots: roots(),
      recursive: recursive(),
      maxDepth: maxDepth(),
      matchMode: matchMode(),
      selectConditions: selectConditions(),
      conditions: conditions(),
    };
    saving.set(true);
    const validationErr = await validateSmartCollectionDraft(draft).finally(() => saving.set(false));
    if (smartCollectionDialog() !== dlg) return;
    if (validationErr) {
      error.set(validationErr);
      return;
    }
    if (dlg.mode === "edit") {
      updateSmartCollection(dlg.collectionId, draft);
      closeSmartCollectionDialog();
    } else {
      const created = createSmartCollection(draft);
      closeSmartCollectionDialog();
      extension.api.workspace.navigate(smartViewPath(created.id));
    }
  };

  const confirmDeleteCollection = () => {
    const col = pendingDeleteSmartCollection();
    if (!col) return;
    const targetPath = smartViewPath(col.id);
    const wasActive = extension.api.workspace.currentDirectory() === targetPath;
    cancelDeleteSmartCollection();
    deleteSmartCollection(col.id);
    if (wasActive) extension.api.workspace.navigate(extension.api.workspace.home);
  };

  return (
    <>
    <extension.ui.Dialog
      open={Boolean(smartCollectionDialog()) && !extension.api.window.picking()}
      onOpenChange={(open) => {
        if (!open) closeSmartCollectionDialog();
      }}
      title={
        isEdit()
          ? t("smartCollections.editor.editTitle")
          : t("smartCollections.editor.createTitle")
      }
      description={t("smartCollections.editor.description")}
      width={640}
      testID="smart-collection-dialog"
      footer={
        <>
          <extension.ui.Button
            label={t("common.cancel")}
            variant="ghost"
            size="sm"
            onPress={closeSmartCollectionDialog}
          />
          <extension.ui.Button
            testID="smart-dialog-save-btn"
            label={isEdit() ? t("common.save") : t("common.create")}
            variant="primary"
            size="sm"
            disabled={saving()}
            onPress={handleSave}
          />
        </>
      }
    >
      <Scroll class="max-h-[480px]" contentClass="gap-4 pr-1">
        {/* 1. Name & Icon */}
        <View class="gap-2.5">
          <extension.ui.Field
            label={t("smartCollections.editor.nameLabel")}
            ref={(r) => {
              nameInput = r;
            }}
            testID="smart-dialog-name-input"
            value={name()}
            onChange={(val) => {
              name.set(val);
              if (error()) error.set(null);
            }}
            onSubmit={handleSave}
            placeholder={t("smartCollections.editor.namePlaceholder")}
          />

          <View class="gap-1.5">
            <extension.ui.Text variant="detail" class="font-medium text-muted-foreground">
              {t("smartCollections.editor.iconLabel")}
            </extension.ui.Text>
            <View class="flex-row flex-wrap gap-1">
              <Each of={SMART_COLLECTION_ICONS} key={(ic) => ic}>
                {(ic) => {
                  const selected = () => icon() === ic();
                  return (
                    <extension.ui.CompactButton
                      selected={selected()}
                      accessibilityLabel={ic()}
                      onPress={() => icon.set(ic())}
                      class="size-7 items-center justify-center border"
                    >
                      <extension.ui.Icon name={ic()} size={14} tone={selected() ? "primary" : "muted"} />
                    </extension.ui.CompactButton>
                  );
                }}
              </Each>
            </View>
          </View>
        </View>

        {/* 2. Search Scopes (Directories) */}
        <View style={extension.api.theme.panelStyle("card")} class="gap-2 border bg-card p-3">
          <View class="flex-row items-center justify-between gap-2">
            <extension.ui.Text variant="section" class="text-foreground">
              {t("smartCollections.editor.scopesTitle")}
            </extension.ui.Text>
            <extension.ui.Button
              testID="smart-dialog-add-folder-btn"
              label={t("smartCollections.editor.addFolder")}
              icon="folder-plus"
              variant="outline"
              size="xs"
              onPress={() => void pickRootFolder()}
            />
          </View>

          <If
            when={roots().length > 0}
            else={
              <extension.ui.Text variant="detail" class="text-muted-foreground">
                {t("smartCollections.editor.noScopes")}
              </extension.ui.Text>
            }
          >
            <View class="gap-1">
              <Each of={roots()} key={(r) => r}>
                {(dir) => (
                  <View class="h-7 flex-row items-center gap-2 rounded-(--radius) border border-border bg-card px-2">
                    <extension.ui.Icon name="folder" size={13} tone="folder" class="shrink-0" />
                    <extension.ui.TruncatedText
                      text={dir()}
                      class="flex-1 min-w-0 truncate text-foreground"
                    />
                    <extension.ui.IconButton
                      icon="x"
                      size="xs"
                      accessibilityLabel={t("smartCollections.editor.removeFolder", {
                        name: folderTitleFromPath(dir()),
                      })}
                      onPress={() => removeRootPath(dir())}
                      class="size-5 shrink-0"
                    />
                  </View>
                )}
              </Each>
            </View>
          </If>

          {/* Quick-add built-in folders (row 1) & user-saved custom folders (row 2) */}
          <View class="gap-1.5 pt-0.5">
            <View class="flex-row flex-wrap items-center gap-1.5">
              <extension.ui.Text variant="caption" class="text-muted-foreground">
                {t("smartCollections.editor.quickAdd")}:
              </extension.ui.Text>
              <Each of={quickFolders()} key={(q) => q.id}>
                {(q) => (
                  <extension.ui.CompactButton
                    accessibilityLabel={q().label}
                    onPress={() => addRootPath(q().path)}
                    class="h-6 flex-row items-center gap-1 border px-2"
                  >
                    <extension.ui.Icon name="plus" size={10} tone="muted" />
                    <extension.ui.Text variant="control" class="text-foreground">{q().label}</extension.ui.Text>
                  </extension.ui.CompactButton>
                )}
              </Each>
            </View>
            <View class="flex-row flex-wrap items-center gap-1.5">
              <extension.ui.Text variant="caption" class="text-muted-foreground">
                {t("smartCollections.editor.savedQuickAdd")}:
              </extension.ui.Text>
              <Each of={customQuickFolders()} key={(q) => q.path}>
                {(q) => (
                  <View class="h-6 flex-row items-center rounded-full border border-border bg-card pl-2 pr-1">
                    <BaseButton
                      tooltip={<extension.ui.TooltipBubble label={q().path} />}
                      accessibilityLabel={q().label}
                      onPress={() => addRootPath(q().path)}
                      class="h-full flex-row items-center gap-1 pr-1 hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <extension.ui.Icon name="plus" size={10} tone="primary" />
                      <extension.ui.Text variant="control" class="max-w-[120px] truncate text-foreground">
                        {q().label}
                      </extension.ui.Text>
                    </BaseButton>
                    <BaseButton
                      tooltip={
                        <extension.ui.TooltipBubble
                          label={t("smartCollections.editor.removeQuickFolder", { name: q().label })}
                        />
                      }
                      accessibilityLabel={t("smartCollections.editor.removeQuickFolder", {
                        name: q().label,
                      })}
                      onPress={() => removeSmartQuickFolder(q().path)}
                      style={{ ...extension.api.theme.rowShape(), ...extension.api.theme.compactPress().transition }}
                      activeStyle={extension.api.theme.compactPress().activeStyle}
                      focusVisibleStyle={extension.api.theme.focusRing()}
                      class={`size-4 items-center justify-center ${extension.api.theme.rowFeedback()}`}
                    >
                      <extension.ui.Icon name="x" size={9} tone="muted" />
                    </BaseButton>
                  </View>
                )}
              </Each>
              <extension.ui.CompactButton
                testID="smart-quick-add-custom-btn"
                accessibilityLabel={t("smartCollections.editor.pickQuickFolderTitle")}
                onPress={() => void pickRootFolder(true)}
                class="h-6 flex-row items-center gap-1 border border-dashed px-2"
              >
                <extension.ui.Icon name="folder-plus" size={10} tone="muted" />
                <extension.ui.Text variant="caption" class="text-muted-foreground">
                  {t("smartCollections.editor.addQuickFolder")}
                </extension.ui.Text>
              </extension.ui.CompactButton>
            </View>
          </View>

          {/* Subfolder recursion & depth */}
          <View class="flex-row flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
            <View class="flex-row items-center gap-2">
              <extension.ui.Switch size="sm"
                testID="smart-dialog-recursive-switch"
                checked={recursive()}
                onCheckedChange={(checked) => recursive.set(checked)}
                accessibilityLabel={t("smartCollections.editor.includeSubfolders")}
              />
              <extension.ui.Text class="text-foreground">
                {t("smartCollections.editor.includeSubfolders")}
              </extension.ui.Text>
            </View>

            <If when={recursive()}>
              <View class="flex-row items-center gap-1">
                <extension.ui.Text variant="caption" class="text-muted-foreground">
                  {t("smartCollections.editor.maxDepth")}:
                </extension.ui.Text>
                <Each of={DEPTH_CHOICES} key={(d) => d}>
                  {(d) => {
                    const selected = () => maxDepth() === d();
                    return (
                      <extension.ui.CompactButton
                        selected={selected()}
                        accessibilityLabel={String(d())}
                        onPress={() => maxDepth.set(d())}
                        class="h-6 min-w-6 items-center justify-center border px-1.5"
                      >
                        <extension.ui.Text
                          variant="control" class={`tabular-nums ${
                            selected() ? "font-semibold text-foreground" : "text-muted-foreground"
                          }`}
                        >
                          {d()}
                        </extension.ui.Text>
                      </extension.ui.CompactButton>
                    );
                  }}
                </Each>
              </View>
            </If>
          </View>
        </View>

        {/* 3. Match Mode & Dynamic Conditions */}
        <View style={extension.api.theme.panelStyle("card")} class="gap-2 border bg-card p-3">
          <View class="flex-row flex-wrap items-center justify-between gap-2">
            <View class="flex-row items-center gap-1.5">
              <extension.ui.Text variant="section" class="text-foreground">
                {t("smartCollections.editor.rulesTitle")}
              </extension.ui.Text>
              <View style={extension.api.theme.segmentTrack()} class="flex-row items-center border border-border p-0.5">
                <extension.ui.CompactButton
                  testID="smart-match-all-btn"
                  selected={matchMode() === "all"}
                  accessibilityLabel={t("smartCollections.editor.matchAll")}
                  onPress={() => matchMode.set("all")}
                  kind="segment"
                  class="h-6 px-2 items-center justify-center"
                >
                  <extension.ui.Text
                    variant="control" class={`${
                      matchMode() === "all"
                        ? "font-semibold text-foreground"
                        : "text-muted-foreground"
                    }`}
                  >
                    {t("smartCollections.editor.matchAll")}
                  </extension.ui.Text>
                </extension.ui.CompactButton>
                <extension.ui.CompactButton
                  testID="smart-match-any-btn"
                  selected={matchMode() === "any"}
                  accessibilityLabel={t("smartCollections.editor.matchAny")}
                  onPress={() => matchMode.set("any")}
                  kind="segment"
                  class="h-6 px-2 items-center justify-center"
                >
                  <extension.ui.Text
                    variant="control" class={`${
                      matchMode() === "any"
                        ? "font-semibold text-foreground"
                        : "text-muted-foreground"
                    }`}
                  >
                    {t("smartCollections.editor.matchAny")}
                  </extension.ui.Text>
                </extension.ui.CompactButton>
              </View>
              <extension.ui.CompactButton
                testID="smart-select-conditions-btn"
                selected={selectConditions()}
                accessibilityLabel={t("smartCollections.editor.selectConditionsA11y")}
                onPress={toggleSelectConditions}
                class="h-7 flex-row items-center gap-1 border px-2"
              >
                <If when={selectConditions()}>
                  <extension.ui.Icon name="check" size={11} tone="primary" />
                </If>
                <extension.ui.Text
                  variant="control" class={`tabular-nums ${
                    selectConditions()
                      ? "font-semibold text-foreground"
                      : "text-muted-foreground"
                  }`}
                >
                  {selectConditions() && conditions().length > 0
                    ? `${t("smartCollections.editor.selectConditions")} (${selectedConditionCount()}/${conditions().length})`
                    : t("smartCollections.editor.selectConditions")}
                </extension.ui.Text>
              </extension.ui.CompactButton>
            </View>

            <extension.ui.Button
              testID="smart-dialog-add-cond-btn"
              label={t("smartCollections.editor.addCondition")}
              icon="plus"
              variant="outline"
              size="xs"
              onPress={addCondition}
            />
          </View>

          <If
            when={conditions().length > 0}
            else={
              <extension.ui.Text variant="detail" class="text-muted-foreground">
                {t("smartCollections.editor.noConditionsHint")}
              </extension.ui.Text>
            }
          >
            <View class="gap-1.5">
              <Each of={conditions()} key={(c) => c.id}>
                {(cond) => {
                  const opsForRow = () => SMART_OPS_BY_FIELD[cond().field];
                  const sizeParts = () => sizeInput(cond());
                  const isRowSelected = () => cond().enabled !== false;

                  return (
                    <View
                      testID={`smart-cond-row-${cond().id}`}
                      class={`flex-row items-center gap-1.5 rounded-(--radius) border p-1.5 ${
                        selectConditions() && !isRowSelected()
                          ? "border-border/60 bg-background/40 opacity-65"
                          : "border-border bg-card"
                      }`}
                    >
                      <If when={selectConditions()}>
                        <extension.ui.Checkbox
                          size="sm"
                          testID={`smart-cond-check-${cond().id}`}
                          checked={isRowSelected()}
                          accessibilityLabel={t("smartCollections.editor.toggleConditionA11y")}
                          onCheckedChange={() => toggleConditionSelected(cond().id)}
                          class="shrink-0"
                        />
                      </If>
                      {/* Field Picker */}
                      <extension.ui.SelectField
                        compact
                        width={96}
                        accessibilityLabel={t("smartCollections.editor.fieldA11y")}
                        value={cond().field}
                        options={FIELD_OPTIONS.map((id) => ({ id, label: () => t(`smartCollections.fields.${id}`) }))}
                        onChange={(id) => changeConditionField(cond().id, id)}
                      />

                      {/* Operator Picker */}
                      <extension.ui.SelectField
                        compact
                        width={112}
                        accessibilityLabel={t("smartCollections.editor.operatorA11y")}
                        value={cond().op}
                        options={opsForRow().map((id) => ({ id, label: () => t(`smartCollections.ops.${id}`) }))}
                        onChange={(id) => updateCondition(cond().id, { op: id })}
                      />

                      {/* Value Editor adapted by field */}
                      <View class="flex-1 min-w-0 flex-row items-center gap-1">
                        <If when={cond().field === "name"}>
                          <extension.ui.Input
                            value={cond().value}
                            onChange={(val) => updateCondition(cond().id, { value: val })}
                            placeholder={
                              cond().op === "regex"
                                ? "^invoice_\\d{4}\\.pdf$"
                                : cond().op === "glob"
                                  ? "*.pdf"
                                  : t("smartCollections.editor.nameValuePlaceholder")
                            }
                            accessibilityLabel={t("smartCollections.editor.valueA11y")}
                            class="h-7 flex-1"
                          />
                          <extension.ui.CompactButton
                            selected={Boolean(cond().caseSensitive)}
                            accessibilityLabel={t("smartCollections.editor.caseSensitive")}
                            onPress={() =>
                              updateCondition(cond().id, {
                                caseSensitive: !cond().caseSensitive,
                              })
                            }
                            class="h-7 px-1.5 shrink-0 items-center justify-center border"
                          >
                            <extension.ui.Text
                              variant="control" class={`font-medium ${
                                cond().caseSensitive ? "text-primary" : "text-muted-foreground"
                              }`}
                            >
                              Aa
                            </extension.ui.Text>
                          </extension.ui.CompactButton>
                        </If>

                        <If when={cond().field === "extension"}>
                          <extension.ui.Input
                            value={cond().value}
                            onChange={(val) => updateCondition(cond().id, { value: val })}
                            placeholder="stl, obj, glb, 3mf"
                            accessibilityLabel={t("smartCollections.editor.valueA11y")}
                            class="h-7 flex-1"
                          />
                        </If>

                        <If when={cond().field === "category"}>
                          <extension.ui.SelectField
                            compact
                            width="fill"
                            accessibilityLabel={t("smartCollections.editor.valueA11y")}
                            value={normalizeSmartCategory(cond().value)}
                            options={CATEGORY_OPTIONS.map((id) => ({ id, label: () => t(`smartCollections.categories.${id}`) }))}
                            onChange={(id) => updateCondition(cond().id, { value: id })}
                          />
                        </If>

                        <If when={cond().field === "size"}>
                          <extension.ui.Input
                            value={sizeParts().amount}
                            onChange={(val) => updateCondition(cond().id, sizePatch(val, sizeParts().unit))}
                            placeholder="100"
                            accessibilityLabel={t("smartCollections.editor.sizeAmountA11y")}
                            class="h-7 flex-1 tabular-nums"
                          />
                          <View class="flex-row items-center gap-0.5 shrink-0">
                            <Each of={["KB", "MB", "GB"] as const} key={(u) => u}>
                              {(u) => {
                                const selected = () => sizeParts().unit === u();
                                return (
                                  <extension.ui.CompactButton
                                    selected={selected()}
                                    accessibilityLabel={u()}
                                    onPress={() => updateCondition(cond().id, sizePatch(sizeParts().amount, u()))}
                                    class="h-7 px-1.5 items-center justify-center border"
                                  >
                                    <extension.ui.Text
                                      variant="control" class={`${
                                        selected()
                                          ? "font-semibold text-foreground"
                                          : "text-muted-foreground"
                                      }`}
                                    >
                                      {u()}
                                    </extension.ui.Text>
                                  </extension.ui.CompactButton>
                                );
                              }}
                            </Each>
                          </View>
                        </If>

                        <If when={cond().field === "modified"}>
                          <extension.ui.Input
                            value={Number.isFinite(cond().numberValue) ? String(cond().numberValue) : cond().value}
                            onChange={(val) => {
                              const parsed = parseConditionNumber(val);
                              updateCondition(cond().id, {
                                value: val, numberValue: parsed,
                              });
                            }}
                            placeholder="7"
                            accessibilityLabel={t("smartCollections.editor.daysA11y")}
                            class="h-7 w-20 tabular-nums"
                          />
                          <extension.ui.Text variant="detail" class="text-muted-foreground">
                            {t("smartCollections.editor.daysUnit")}
                          </extension.ui.Text>
                        </If>

                        <If when={cond().field === "entryType"}>
                          <View class="flex-1 flex-row items-center gap-1">
                            <Each of={["file", "folder"] as const} key={(et) => et}>
                              {(et) => {
                                const selected = () => (cond().value || "file") === et();
                                return (
                                  <extension.ui.CompactButton
                                    selected={selected()}
                                    accessibilityLabel={t(`smartCollections.entryTypes.${et()}`)}
                                    onPress={() => updateCondition(cond().id, { value: et() })}
                                    class="h-7 flex-1 items-center justify-center border"
                                  >
                                    <extension.ui.Text
                                      variant="control" class={`${
                                        selected()
                                          ? "font-semibold text-foreground"
                                          : "text-muted-foreground"
                                      }`}
                                    >
                                      {t(`smartCollections.entryTypes.${et()}`)}
                                    </extension.ui.Text>
                                  </extension.ui.CompactButton>
                                );
                              }}
                            </Each>
                          </View>
                        </If>

                        <If when={cond().field === "tag"}>
                          <If
                            when={cond().op === "hasColor"}
                            else={
                              <extension.ui.Text variant="detail" class="px-1 text-muted-foreground">
                                {t("smartCollections.editor.noValueNeeded")}
                              </extension.ui.Text>
                            }
                          >
                            <View class="flex-row items-center gap-1.5 px-1">
                              <Each of={extension.api.tags.colors} key={(tc) => tc.id}>
                                {(tc) => {
                                  const selected = () => cond().value === tc().id;
                                  return (
                                    <extension.ui.CompactButton
                                      selected={selected()}
                                      accessibilityLabel={t(`tags.${tc().id}`)}
                                      onPress={() => updateCondition(cond().id, { value: tc().id })}
                                      kind="swatch"
                                      class="size-6 items-center justify-center rounded-full border"
                                    >
                                      <View
                                        style={{ backgroundColor: tc().hex }}
                                        class="size-3 rounded-full"
                                      />
                                    </extension.ui.CompactButton>
                                  );
                                }}
                              </Each>
                            </View>
                          </If>
                        </If>
                      </View>

                      <extension.ui.IconButton
                        icon="x"
                        size="xs"
                        accessibilityLabel={t("smartCollections.editor.removeCondition")}
                        onPress={() => removeCondition(cond().id)}
                        class="size-6 shrink-0"
                      />
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>
        </View>

        <If when={error()}>
          {(msg) => (
            <View
              testID="smart-dialog-error"
              class="flex-row items-center gap-2 rounded-(--radius) border border-destructive/40 bg-destructive/10 px-3 py-2"
            >
              <extension.ui.Icon name="alert-circle" size={14} tone="destructive" class="shrink-0" />
              <extension.ui.Text variant="detail" class="flex-1 text-destructive">{msg()}</extension.ui.Text>
            </View>
          )}
        </If>
      </Scroll>
    </extension.ui.Dialog>

    <extension.ui.Dialog
      open={Boolean(pendingDeleteSmartCollection())}
      onOpenChange={(open) => {
        if (!open) cancelDeleteSmartCollection();
      }}
      title={t("smartCollections.deleteConfirmTitle")}
      description={
        pendingDeleteSmartCollection()
          ? t("smartCollections.deleteConfirmDesc", {
              name: smartCollectionDisplayName(pendingDeleteSmartCollection()!),
            })
          : ""
      }
      width={420}
      testID="smart-delete-confirm-dialog"
      footer={
        <>
          <extension.ui.Button
            label={t("common.cancel")}
            variant="ghost"
            size="sm"
            onPress={cancelDeleteSmartCollection}
          />
          <extension.ui.Button
            testID="smart-delete-confirm-btn"
            label={t("common.delete")}
            variant="danger"
            size="sm"
            onPress={confirmDeleteCollection}
          />
        </>
      }
    />
    </>
  );
}
