import { extension } from "./plugin";
import { folderTitleFromPath } from "../../../sdk/format";
import {
  MOVE_SUBFOLDER_OPTIONS,
  type ActionStepDraft,
  createDefaultActionStep,
  actionToStepDraft,
  stepDraftToAction,
  moveHintKeyForStep,
  formatActionStepSummary,
  validateActionStepDraft,
} from "./tidyActionEditor";
import type { ConflictPolicy, FileEntry } from "../../../sdk/types";
import { t } from "./i18n";
import {
  addTidySourceQuickFolder,
  addTidyDestQuickFolder,
  removeTidySourceQuickFolder,
  removeTidyDestQuickFolder,
  tidySourceQuickFolders,
  tidyAutoWatchEnabled,
  tidyDestQuickFolders,
} from "./tidySettings";
import {
  cancelDeleteTidyRule,
  closeTidyRuleDialog,
  createTidyRule,
  deleteTidyRule,
  getTidyRule,
  pendingDeleteTidyRule,
  tidyRuleDialog,
  updateTidyRule,
  validateTidyRuleDraft,
  type TidyActionKind,
  type TidyRuleDraft,
} from "./tidyRules";
import {
  createDefaultCondition,
  defaultOpForField,
  normalizeSmartCategory,
  sortConditionsSelectedFirst,
  type SmartConditionField,
  SMART_OPS_BY_FIELD,
  parseConditionNumber,
  sizeInput,
  sizePatch,
  type SmartMatchMode,
  type SmartCondition,
} from "../../../shared/rules/conditions";
import {
  getTidyRuleActions,
  resolveTidyDestDir,
  resolveTidyRenameTarget,
  tidyRuleDisplayName,
} from "./tidyTemplates";
import { TidyDragHandle } from "./TidyDragHandle";
// Visual rule editor dialog for creating and editing Folder Auto-Tidy rules.
import type { InputRef } from "nsh";
import { effect, linkedSignal, Scroll, signal, View } from "nsh";
import { Button as BaseButton } from "nsh/base";

const FIELD_OPTIONS: readonly SmartConditionField[] = [
  "name",
  "extension",
  "category",
  "size",
  "modified",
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
  "file",
] as const;

const ACTION_KINDS: readonly TidyActionKind[] = ["move", "tag", "rename", "extract", "trash"];
const CONFLICT_POLICIES: readonly ConflictPolicy[] = ["keepBoth", "skip"];

const RENAME_TEMPLATE_PRESETS = [
  { tpl: "{year}-{month}_{name}", labelKey: "tidyRules.editor.tplRenameYearMonth" },
  { tpl: "{year}-{month}-{day}_{name}", labelKey: "tidyRules.editor.tplRenameDate" },
  { tpl: "{category}_{name}", labelKey: "tidyRules.editor.tplRenameCategory" },
] as const;
const EXTRACT_TEMPLATE_PRESETS = [
  { tpl: "{name}", labelKey: "tidyRules.editor.tplExtractSameName" },
  { tpl: "{category}\\{name}", labelKey: "tidyRules.editor.tplExtractCategory" },
] as const;
const DEPTH_CHOICES = [1, 2, 3, 4] as const;

function sampleDocumentEntry(): FileEntry {
  return {
    name: "invoice.pdf",
    path: "C:\\Downloads\\invoice.pdf",
    isDir: false,
    isHidden: false,
    size: 2048,
    modifiedMs: Date.now() - 45 * 86_400_000,
    extension: "pdf",
    kind: "document",
  };
}

function sampleArchiveEntry(): FileEntry {
  return {
    name: "report.zip",
    path: "C:\\Downloads\\report.zip",
    isDir: false,
    isHidden: false,
    size: 4096,
    modifiedMs: Date.now(),
    extension: "zip",
    kind: "archive",
  };
}

function formatPreviewDest(resolvedDir: string, baseFolder: string, fileName?: string): string {
  const normDir = resolvedDir.replace(/\//g, "\\").replace(/\\+$/, "");
  const normBase = baseFolder.replace(/\//g, "\\").replace(/\\+$/, "");
  const baseLabel = normBase ? folderTitleFromPath(normBase) : "Folder";
  let displayDir = normDir;
  if (normBase && extension.api.format.pathKey(normDir) === extension.api.format.pathKey(normBase)) {
    displayDir = baseLabel;
  } else if (normBase && extension.api.format.pathKey(normDir).startsWith(`${extension.api.format.pathKey(normBase)}\\`)) {
    displayDir = `${baseLabel}\\${normDir.slice(normBase.length + 1)}`;
  }
  return fileName ? `${displayDir}\\${fileName}` : `${displayDir}\\`;
}

const MAX_ACTION_STEPS = 5;

type StepEditorModalState = {
  mode: "add" | "edit";
  stepIndex: number;
  draft: ActionStepDraft;
  error: string | null;
} | null;

export function TidyRuleDialog() {
  const existing = () => {
    const dlg = tidyRuleDialog();
    return dlg?.mode === "edit" ? getTidyRule(dlg.ruleId) : undefined;
  };
  const name = linkedSignal(() => {
    const rule = existing();
    return rule ? tidyRuleDisplayName(rule) : "";
  });
  const enabled = linkedSignal(() => existing()?.enabled ?? true);
  const autoWatch = linkedSignal(() => !!existing()?.autoWatch);
  const targetFolder = linkedSignal(() => {
    const dlg = tidyRuleDialog();
    if (!dlg) return "";
    if (dlg.mode === "edit") return existing()?.targetFolder ?? "";
    return dlg.initialFolder ?? extension.api.fs.quickAccess().find((q) => q.id === "downloads")?.path ??
      extension.api.fs.homeDirectory();
  });
  const recursive = linkedSignal(() => !!existing()?.recursive);
  const maxDepth = linkedSignal(() => existing()?.maxDepth ?? 2);
  const matchMode = linkedSignal<SmartMatchMode>(() => existing()?.matchMode ?? "all");
  const selectConditions = linkedSignal(() => !!existing()?.selectConditions);
  const conditions = linkedSignal<SmartCondition[]>(() => {
    const rule = existing();
    if (!rule) return [createDefaultCondition("extension")];
    const loaded = rule.conditions.map((c) => ({ ...c }));
    return rule.selectConditions ? sortConditionsSelectedFirst(loaded) : loaded;
  });
  const actionSteps = linkedSignal<ActionStepDraft[]>(() => {
    const rule = existing();
    return rule ? getTidyRuleActions(rule).map(actionToStepDraft) : [createDefaultActionStep("move")];
  });
  function resetOnOpen<T>(initial: T) {
    return linkedSignal<T>(() => {
      void tidyRuleDialog();
      return initial;
    });
  }
  const stepEditor = resetOnOpen<StepEditorModalState>(null);
  const error = resetOnOpen<string | null>(null);
  let nameInput: InputRef | undefined;

  const quickFolders = () => {
    const allowed = new Set(["downloads", "desktop", "documents"]);
    return extension.api.fs.quickAccess().filter((item) => allowed.has(item.id));
  };

  const customQuickFolders = () => {
    const builtinKeys = new Set(quickFolders().map((q) => extension.api.format.pathKey(q.path)));
    return tidySourceQuickFolders()
      .filter((p) => !builtinKeys.has(extension.api.format.pathKey(p)))
      .map((path) => ({ path, label: folderTitleFromPath(path) || path }));
  };

  const customDestQuickFolders = () =>
    tidyDestQuickFolders().map((path) => ({ path, label: folderTitleFromPath(path) || path }));

  effect(() => {
    if (tidyRuleDialog()) setTimeout(() => nameInput?.focus(), 0);
  });

  const isEdit = () => tidyRuleDialog()?.mode === "edit";

  const pickTargetFolder = async (saveQuick = false) => {
    const rule = tidyRuleDialog();
    const picked = await extension.api.window.pickFolder(
      targetFolder(),
      saveQuick ? t("smartCollections.editor.pickQuickFolderTitle") : t("tidyRules.editor.pickFolderTitle"),
    );
    if (!picked || tidyRuleDialog() !== rule) return;
    if (saveQuick) addTidySourceQuickFolder(picked);
    targetFolder.set(picked);
    error.set(null);
  };

  const openAddActionStepModal = () => {
    const cur = actionSteps();
    if (cur.length >= MAX_ACTION_STEPS) return;
    if (cur[cur.length - 1]?.kind === "trash") return;
    const used = new Set(cur.map((s) => s.kind));
    const nextKind: TidyActionKind = !used.has("tag")
      ? "tag"
      : !used.has("move")
        ? "move"
        : !used.has("rename")
          ? "rename"
          : "tag";
    stepEditor.set({
      mode: "add",
      stepIndex: cur.length,
      draft: createDefaultActionStep(nextKind),
      error: null,
    });
  };

  const openEditActionStepModal = (index: number) => {
    const target = actionSteps()[index];
    if (!target) return;
    stepEditor.set({
      mode: "edit",
      stepIndex: index,
      draft: { ...target },
      error: null,
    });
  };

  const closeStepEditorModal = () => {
    stepEditor.set(null);
  };

  const patchEditingStep = (patch: Partial<ActionStepDraft>) => {
    stepEditor.update((cur) => {
      if (!cur) return cur;
      return { ...cur, draft: { ...cur.draft, ...patch }, error: null };
    });
  };

  const updateEditingStepMoveBaseDir = (val: string) => {
    stepEditor.update((cur) => {
      if (!cur) return cur;
      const nextMode =
        !val.trim() && cur.draft.moveSubMode === "none" ? "custom" : cur.draft.moveSubMode;
      return {
        ...cur,
        draft: { ...cur.draft, moveBaseDir: val, moveSubMode: nextMode },
        error: null,
      };
    });
  };

  const commitStepEditorModal = () => {
    const cur = stepEditor();
    if (!cur) return;
    const err = validateActionStepDraft(cur.draft);
    if (err) {
      stepEditor.set({ ...cur, error: err });
      return;
    }
    if (cur.mode === "add") {
      actionSteps.update((list) => [...list, { ...cur.draft }]);
    } else {
      actionSteps.update((list) =>
        list.map((s, idx) => (idx === cur.stepIndex ? { ...cur.draft } : s)),
      );
    }
    stepEditor.set(null);
    if (error()) error.set(null);
  };

  const removeActionStep = (id: string) => {
    actionSteps.update((list) => (list.length <= 1 ? list : list.filter((s) => s.id !== id)));
    if (error()) error.set(null);
  };

  const reorderActionStep = (stepId: string, targetIndex: number) => {
    actionSteps.update((list) => {
      const from = list.findIndex((s) => s.id === stepId);
      if (from < 0) return list;
      const clamped = Math.max(0, Math.min(list.length - 1, targetIndex));
      if (from === clamped) return list;
      const copy = [...list];
      const [moved] = copy.splice(from, 1);
      copy.splice(clamped, 0, moved);
      return copy;
    });
    if (error()) error.set(null);
  };

  const pickDestFolderForEditingStep = async (saveQuick = false) => {
    const step = stepEditor();
    if (!step) return;
    const picked = await extension.api.window.pickFolder(
      step.draft.moveBaseDir.trim() || targetFolder(),
      saveQuick ? t("smartCollections.editor.pickQuickFolderTitle") : t("tidyRules.editor.pickDestFolderTitle"),
    );
    if (!picked || stepEditor() !== step) return;
    if (saveQuick) addTidyDestQuickFolder(picked);
    updateEditingStepMoveBaseDir(picked);
  };

  const previewPipelineSteps = (steps: readonly ActionStepDraft[]) => {
    try {
      return describePipeline(steps);
    } catch {
      return t("tidyRules.errors.destRequired");
    }
  };

  const describePipeline = (steps: readonly ActionStepDraft[]) => {
    const hasExtract = steps.some((s) => s.kind === "extract");
    const initial = hasExtract ? sampleArchiveEntry() : sampleDocumentEntry();
    const base = targetFolder().trim() || extension.api.fs.homeDirectory();
    let curEntry: FileEntry = initial;
    let curDir = base;
    let curName = initial.name;
    const segments: string[] = [initial.name];

    for (const step of steps) {
      const act = stepDraftToAction(step);
      if (act.kind === "move") {
        const destDir = act.destTemplate
          ? resolveTidyDestDir(act.destTemplate, curEntry, base)
          : base;
        curDir = destDir;
        curEntry = { ...curEntry, path: `${destDir}\\${curName}` };
        segments.push(formatPreviewDest(curDir, base, curName));
      } else if (act.kind === "rename") {
        const renamed = resolveTidyRenameTarget(act.nameTemplate || "{name}", curEntry);
        if (renamed) {
          curName = renamed;
          curEntry = { ...curEntry, name: curName, path: `${curDir}\\${curName}` };
          segments.push(
            segments.length > 1 ? formatPreviewDest(curDir, base, curName) : curName,
          );
        }
      } else if (act.kind === "tag") {
        segments.push(`+${t(`tags.${act.color}`)}`);
      } else if (act.kind === "extract") {
        const extractedDir = resolveTidyDestDir(act.destTemplate || "{name}", curEntry, curDir);
        segments.push(
          t("tidyRules.editor.previewExtractTo", {
            dest: formatPreviewDest(extractedDir, base),
          }),
        );
        if (act.trashArchiveAfter) {
          segments.push(t("tidyRules.editor.previewTrashSource"));
          break;
        }
      } else if (act.kind === "trash") {
        segments.push(t("common.recycleBin"));
        break;
      }
    }

    return segments.join(" → ");
  };

  const pipelinePreviewText = () => previewPipelineSteps(actionSteps());

  const editingStepPreviewText = () => {
    const cur = stepEditor();
    if (!cur) return "";
    return previewPipelineSteps([cur.draft]);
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
    const dlg = tidyRuleDialog();
    if (!dlg || saving()) return;
    const actions = actionSteps().map(stepDraftToAction);
    const draft: TidyRuleDraft = {
      name: name(),
      enabled: enabled(),
      autoWatch: autoWatch(),
      targetFolder: targetFolder(),
      recursive: recursive(),
      maxDepth: maxDepth(),
      matchMode: matchMode(),
      selectConditions: selectConditions(),
      conditions: conditions(),
      action: actions[0],
      actions,
    };
    saving.set(true);
    const validationErr = await validateTidyRuleDraft(
      draft,
      dlg.mode === "edit" ? dlg.ruleId : undefined,
    );
    saving.set(false);
    if (tidyRuleDialog() !== dlg) return;
    if (validationErr) {
      error.set(validationErr);
      return;
    }
    if (dlg.mode === "edit") {
      updateTidyRule(dlg.ruleId, draft);
    } else {
      createTidyRule(draft);
    }
    closeTidyRuleDialog();
  };

  const confirmDeleteRule = () => {
    const rule = pendingDeleteTidyRule();
    if (!rule) return;
    cancelDeleteTidyRule();
    deleteTidyRule(rule.id);
  };

  return (
    <>
    <extension.ui.Dialog
      open={Boolean(tidyRuleDialog()) && !extension.api.window.picking()}
      onOpenChange={(open) => {
        if (!open) closeTidyRuleDialog();
      }}
      title={
        isEdit() ? t("tidyRules.editor.editTitle") : t("tidyRules.editor.createTitle")
      }
      description={t("tidyRules.editor.description")}
      width={660}
      testID="tidy-rule-dialog"
      footer={
        <>
          <extension.ui.Button
            label={t("common.cancel")}
            variant="ghost"
            size="sm"
            onPress={closeTidyRuleDialog}
          />
          <extension.ui.Button
            testID="tidy-rule-save-btn"
            disabled={saving()}
            label={isEdit() ? t("common.save") : t("common.create")}
            variant="primary"
            size="sm"
            onPress={handleSave}
          />
        </>
      }
    >
      <Scroll class="max-h-[480px]" contentClass="gap-4 pr-1">
        {/* 1. Name & Enabled */}
        <View class="flex-row items-end gap-3">
          <View class="flex-1 min-w-0">
            <extension.ui.Field
              label={t("tidyRules.editor.nameLabel")}
              ref={(r) => {
                nameInput = r;
              }}
              testID="tidy-rule-name-input"
              value={name()}
              onChange={(val) => {
                name.set(val);
                if (error()) error.set(null);
              }}
              onSubmit={handleSave}
              placeholder={t("tidyRules.editor.namePlaceholder")}
            />
          </View>
          <View class="h-8 flex-row items-center gap-2 pb-1">
            <extension.ui.Switch size="sm"
              checked={enabled()}
              onCheckedChange={(checked) => enabled.set(checked)}
              accessibilityLabel={t("tidyRules.editor.enabledLabel")}
            />
            <extension.ui.Text class="text-foreground">{t("tidyRules.editor.enabledLabel")}</extension.ui.Text>
          </View>
        </View>

        {/* 2. Target Folder */}
        <View style={extension.api.theme.panelStyle("card")} class="gap-2 border bg-card p-3">
          <extension.ui.Text variant="section" class="text-foreground">
            {t("tidyRules.editor.targetFolderTitle")}
          </extension.ui.Text>
          <View class="flex-row items-center gap-2">
            <extension.ui.Input
              testID="tidy-rule-folder-input"
              value={targetFolder()}
              onChange={(val) => {
                targetFolder.set(val);
                if (error()) error.set(null);
              }}
              placeholder="C:\Users\...\Downloads"
              accessibilityLabel={t("tidyRules.editor.targetFolderTitle")}
              class="h-8 flex-1"
            />
            <extension.ui.Button
              label={t("tidyRules.editor.browse")}
              icon="folder-open"
              variant="outline"
              size="xs"
              testID="tidy-rule-browse-btn"
              onPress={() => void pickTargetFolder()}
            />
          </View>
          <View class="gap-1.5">
            <View class="flex-row flex-wrap items-center gap-1.5">
              <extension.ui.Text variant="caption" class="text-muted-foreground">
                {t("smartCollections.editor.quickAdd")}:
              </extension.ui.Text>
              <Each of={quickFolders()} key={(q) => q.id}>
                {(q) => (
                  <extension.ui.CompactButton
                    accessibilityLabel={q().label}
                    onPress={() => targetFolder.set(q().path)}
                    class="h-6 flex-row items-center gap-1 border px-2"
                  >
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
                      onPress={() => targetFolder.set(q().path)}
                      class="h-full flex-row items-center gap-1 pr-1 hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring"
                    >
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
                      onPress={() => removeTidySourceQuickFolder(q().path)}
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
                testID="tidy-quick-add-custom-btn"
                accessibilityLabel={t("smartCollections.editor.pickQuickFolderTitle")}
                onPress={() => void pickTargetFolder(true)}
                class="h-6 flex-row items-center gap-1 border border-dashed px-2"
              >
                <extension.ui.Icon name="folder-plus" size={10} tone="muted" />
                <extension.ui.Text variant="caption" class="text-muted-foreground">
                  {t("smartCollections.editor.addQuickFolder")}
                </extension.ui.Text>
              </extension.ui.CompactButton>
            </View>
          </View>
          <View class="flex-row flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
            <View class="flex-row items-center gap-2">
              <extension.ui.Switch size="sm"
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
                  {(d) => (
                    <extension.ui.CompactButton
                      selected={maxDepth() === d()}
                      accessibilityLabel={String(d())}
                      onPress={() => maxDepth.set(d())}
                      class="h-6 min-w-6 items-center justify-center border px-1.5"
                    >
                      <extension.ui.Text variant="control" class="text-foreground tabular-nums">{d()}</extension.ui.Text>
                    </extension.ui.CompactButton>
                  )}
                </Each>
              </View>
            </If>
          </View>
          <If when={tidyAutoWatchEnabled()}>
            <View class="gap-1 border-t border-border pt-2">
              <View class="flex-row items-center gap-2">
                <extension.ui.Switch size="sm"
                  testID="tidy-rule-autowatch-switch"
                  checked={autoWatch()}
                  onCheckedChange={(checked) => autoWatch.set(checked)}
                  accessibilityLabel={t("tidyRules.editor.autoWatchLabel")}
                />
                <extension.ui.Text class="text-foreground">
                  {t("tidyRules.editor.autoWatchLabel")}
                </extension.ui.Text>
              </View>
              <extension.ui.Text variant="caption" class="text-muted-foreground">
                {t("tidyRules.editor.autoWatchHint")}
              </extension.ui.Text>
            </View>
          </If>
        </View>

        {/* 3. Conditions */}
        <View style={extension.api.theme.panelStyle("card")} class="gap-2 border bg-card p-3">
          <View class="flex-row flex-wrap items-center justify-between gap-2">
            <View class="flex-row items-center gap-1.5">
              <extension.ui.Text variant="section" class="text-foreground">
                {t("smartCollections.editor.rulesTitle")}
              </extension.ui.Text>
              <View style={extension.api.theme.segmentTrack()} class="flex-row items-center border border-border p-0.5">
                <extension.ui.CompactButton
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
                testID="tidy-select-conditions-btn"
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
              label={t("smartCollections.editor.addCondition")}
              icon="plus"
              variant="outline"
              size="xs"
              onPress={addCondition}
            />
          </View>

          <View class="gap-1.5">
            <Each of={conditions()} key={(c) => c.id}>
              {(cond) => {
                const opsForRow = () => SMART_OPS_BY_FIELD[cond().field];
                const sizeParts = () => sizeInput(cond());
                const isRowSelected = () => cond().enabled !== false;
                return (
                  <View
                    testID={`tidy-cond-row-${cond().id}`}
                    class={`flex-row items-center gap-1.5 rounded-(--radius) border p-1.5 ${
                      selectConditions() && !isRowSelected()
                        ? "border-border/60 bg-background/40 opacity-65"
                        : "border-border bg-card"
                    }`}
                  >
                    <If when={selectConditions()}>
                      <extension.ui.Checkbox
                        size="sm"
                        testID={`tidy-cond-check-${cond().id}`}
                        checked={isRowSelected()}
                        accessibilityLabel={t("smartCollections.editor.toggleConditionA11y")}
                        onCheckedChange={() => toggleConditionSelected(cond().id)}
                        class="shrink-0"
                      />
                    </If>
                    <extension.ui.SelectField
                      compact
                      width={96}
                      accessibilityLabel={t("smartCollections.editor.fieldA11y")}
                      value={cond().field}
                      options={FIELD_OPTIONS.map((id) => ({ id, label: () => t(`smartCollections.fields.${id}`) }))}
                      onChange={(id) => changeConditionField(cond().id, id)}
                    />

                    <extension.ui.SelectField
                      compact
                      width={112}
                      accessibilityLabel={t("smartCollections.editor.operatorA11y")}
                      value={cond().op}
                      options={opsForRow().map((id) => ({ id, label: () => t(`smartCollections.ops.${id}`) }))}
                      onChange={(id) => updateCondition(cond().id, { op: id })}
                    />

                    <View class="flex-1 min-w-0 flex-row items-center gap-1">
                      <If when={cond().field === "name"}>
                        <extension.ui.Input
                          value={cond().value}
                          onChange={(val) => updateCondition(cond().id, { value: val })}
                          placeholder={cond().op === "regex" ? "^invoice_\\d+\\.pdf$" : "*.pdf"}
                          accessibilityLabel={t("smartCollections.editor.valueA11y")}
                          class="h-7 flex-1"
                        />
                      </If>
                      <If when={cond().field === "extension"}>
                        <extension.ui.Input
                          value={cond().value}
                          onChange={(val) => updateCondition(cond().id, { value: val })}
                          placeholder="exe, msi, pdf"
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
                        <Each of={["KB", "MB", "GB"] as const} key={(u) => u}>
                          {(u) => (
                            <extension.ui.CompactButton
                              selected={sizeParts().unit === u()}
                              accessibilityLabel={u()}
                              onPress={() => updateCondition(cond().id, sizePatch(sizeParts().amount, u()))}
                              class="h-7 px-1.5 items-center justify-center border"
                            >
                              <extension.ui.Text variant="control" class="text-foreground">{u()}</extension.ui.Text>
                            </extension.ui.CompactButton>
                          )}
                        </Each>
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
                          accessibilityLabel={t("smartCollections.editor.daysA11y")}
                          class="h-7 w-20 tabular-nums"
                        />
                        <extension.ui.Text variant="detail" class="text-muted-foreground">
                          {t("smartCollections.editor.daysUnit")}
                        </extension.ui.Text>
                      </If>
                      <If when={cond().field === "entryType"}>
                        <Each of={["file"] as const} key={(et) => et}>
                          {(et) => (
                            <extension.ui.CompactButton
                              selected={(cond().value || "file") === et()}
                              accessibilityLabel={t(`smartCollections.entryTypes.${et()}`)}
                              onPress={() => updateCondition(cond().id, { value: et() })}
                              class="h-7 flex-1 items-center justify-center border"
                            >
                              <extension.ui.Text class="text-foreground">
                                {t(`smartCollections.entryTypes.${et()}`)}
                              </extension.ui.Text>
                            </extension.ui.CompactButton>
                          )}
                        </Each>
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
                          <View class="flex-row items-center gap-1 px-1">
                            <Each of={extension.api.tags.colors} key={(tc) => tc.id}>
                              {(tc) => (
                                <extension.ui.CompactButton
                                  selected={cond().value === tc().id}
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
                              )}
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
        </View>

        {/* 4. Multi-step Action Summary List (compact rows + sub-dialog detail editor) */}
        <View style={extension.api.theme.panelStyle("card")} class="gap-2.5 border bg-card p-3">
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-2">
              <extension.ui.Text variant="section" class="text-foreground">
                {t("tidyRules.editor.actionTitle")}
              </extension.ui.Text>
              <If when={actionSteps().length > 1}>
                <extension.ui.Badge
                  label={t("tidyRules.editor.stepCountBadge", { count: actionSteps().length })}
                />
              </If>
            </View>
            <extension.ui.Button
              testID="tidy-add-action-btn"
              label={t("tidyRules.editor.addAction")}
              icon="plus"
              variant="outline"
              size="xs"
              disabled={
                actionSteps().length >= MAX_ACTION_STEPS ||
                actionSteps()[actionSteps().length - 1]?.kind === "trash"
              }
              onPress={openAddActionStepModal}
            />
          </View>

          <View class="gap-1.5">
            <Each of={actionSteps()} key={(s) => s.id}>
              {(step, idx) => {
                const isMulti = () => actionSteps().length > 1;
                return (
                  <View
                    testID={`tidy-action-step-${idx()}`}
                    style={extension.api.theme.rowShape()}
                    class={`relative h-9 flex-row items-center gap-2 border border-border bg-card px-2 ${extension.api.theme.rowFeedback()}`}
                  >
                    <If when={isMulti()}>
                      <TidyDragHandle
                        kind="tidy-step"
                        id={step().id}
                        index={idx()}
                        label={formatActionStepSummary(step())}
                        testID={`tidy-drag-step-${idx()}`}
                        accessibilityLabel={t("tidyRules.editor.dragStepA11y", { index: idx() + 1 })}
                        reorder={reorderActionStep}
                      />
                    </If>

                    <BaseButton
                      testID={`tidy-edit-step-row-${idx()}`}
                      accessibilityLabel={t("tidyRules.editor.editStepA11y", { index: idx() + 1 })}
                      onPress={() => openEditActionStepModal(idx())}
                      style={extension.api.theme.rowShape()}
                      focusVisibleStyle={extension.api.theme.focusRing()}
                      class="h-full flex-1 min-w-0 flex-row items-center gap-2 hover:opacity-85"
                    >
                      <View class="size-5 shrink-0 items-center justify-center rounded-full bg-primary/12">
                        <extension.ui.Text variant="caption" class="font-semibold text-primary tabular-nums">
                          {idx() + 1}
                        </extension.ui.Text>
                      </View>
                      <extension.ui.Badge
                        label={t(`tidyRules.actionKinds.${step().kind}`)}
                        class="shrink-0"
                      />
                      <If when={step().kind === "tag"}>
                        <View
                          style={{ backgroundColor: extension.api.tags.definition(step().tagColor).hex }}
                          class="size-2.5 shrink-0 rounded-full"
                        />
                      </If>
                      <extension.ui.TruncatedText
                        text={formatActionStepSummary(step())}
                        variant="detail" class="min-w-0 flex-1 truncate text-muted-foreground"
                      />
                    </BaseButton>

                    <View class="shrink-0 flex-row items-center gap-0.5">
                      <extension.ui.IconButton
                        testID={`tidy-edit-step-btn-${idx()}`}
                        icon="pencil"
                        size="xs"
                        tooltip={t("tidyRules.editor.configureStep")}
                        accessibilityLabel={t("tidyRules.editor.configureStep")}
                        onPress={() => openEditActionStepModal(idx())}
                      />
                      <If when={isMulti()}>
                        <extension.ui.IconButton
                          testID={`tidy-remove-step-${idx()}`}
                          icon="x"
                          size="xs"
                          tooltip={t("common.delete")}
                          accessibilityLabel={t("common.delete")}
                          onPress={() => removeActionStep(step().id)}
                        />
                      </If>
                    </View>
                  </View>
                );
              }}
            </Each>
          </View>

          {/* Unified end-to-end pipeline example preview */}
          <View class="flex-row items-start gap-1.5 rounded-(--radius) bg-muted/60 px-2.5 py-2">
            <extension.ui.Icon name="eye" size={12} tone="primary" class="mt-0.5 shrink-0" />
            <extension.ui.Text variant="caption" class="shrink-0 leading-4 text-muted-foreground">
              {t("tidyRules.editor.previewExample")}:
            </extension.ui.Text>
            <extension.ui.Text variant="control" class="min-w-0 flex-1 leading-4 font-medium text-foreground">
              {pipelinePreviewText()}
            </extension.ui.Text>
          </View>
        </View>

        <If when={error()}>
          {(msg) => (
            <View
              testID="tidy-rule-dialog-error"
              class="flex-row items-center gap-2 rounded-(--radius) border border-destructive/40 bg-destructive/10 px-3 py-2"
            >
              <extension.ui.Icon name="alert-circle" size={14} tone="destructive" class="shrink-0" />
              <extension.ui.Text variant="detail" class="flex-1 text-destructive">{msg()}</extension.ui.Text>
            </View>
          )}
        </If>
      </Scroll>
    </extension.ui.Dialog>

    {/* Sub-dialog: Focused action step detail editor */}
    <extension.ui.Dialog
      open={Boolean(stepEditor()) && !extension.api.window.picking()}
      onOpenChange={(open) => {
        if (!open) closeStepEditorModal();
      }}
      title={
        stepEditor()?.mode === "add"
          ? t("tidyRules.editor.addActionTitle")
          : t("tidyRules.editor.editActionTitle", {
              index: (stepEditor()?.stepIndex ?? 0) + 1,
            })
      }
      width={580}
      testID="tidy-step-editor-dialog"
      footer={
        <>
          <extension.ui.Button
            label={t("common.cancel")}
            variant="ghost"
            size="sm"
            onPress={closeStepEditorModal}
          />
          <extension.ui.Button
            testID="tidy-step-editor-save-btn"
            label={
              stepEditor()?.mode === "add" ? t("tidyRules.editor.addAction") : t("common.save")
            }
            variant="primary"
            size="sm"
            onPress={commitStepEditorModal}
          />
        </>
      }
    >
      <If when={stepEditor()}>
        {(cur) => {
          const step = () => cur().draft;
          return (
            <View class="gap-3">
              {/* Action Kind Selector */}
              <View class="flex-row flex-wrap gap-1.5">
                <Each of={ACTION_KINDS} key={(k) => k}>
                  {(k) => {
                    const selected = () => step().kind === k();
                    return (
                      <extension.ui.CompactButton
                        testID={`tidy-action-kind-${k()}`}
                        selected={selected()}
                        accessibilityLabel={t(`tidyRules.actionKinds.${k()}`)}
                        onPress={() => patchEditingStep({ kind: k() })}
                        class="h-7 flex-1 min-w-20 items-center justify-center border px-2"
                      >
                        <extension.ui.Text
                          variant="control" class={`${
                            selected() ? "font-semibold text-foreground" : "text-muted-foreground"
                          }`}
                        >
                          {t(`tidyRules.actionKinds.${k()}`)}
                        </extension.ui.Text>
                      </extension.ui.CompactButton>
                    );
                  }}
                </Each>
              </View>

              <If when={step().kind === "move"}>
                <View class="gap-2.5">
                  <View class="gap-1">
                    <extension.ui.Text class="font-medium text-foreground">
                      {t("tidyRules.editor.destBaseLabel")}
                    </extension.ui.Text>
                    <View class="flex-row items-center gap-2">
                      <extension.ui.Input
                        testID="tidy-action-dest-input"
                        value={step().moveBaseDir}
                        onChange={updateEditingStepMoveBaseDir}
                        placeholder={t("tidyRules.editor.destBasePlaceholder")}
                        accessibilityLabel={t("tidyRules.editor.destBaseLabel")}
                        class="h-8 flex-1"
                      />
                      <If when={step().moveBaseDir.trim().length > 0}>
                        <extension.ui.IconButton
                          icon="x"
                          size="xs"
                          tooltip={t("tidyRules.editor.useCurrentFolder")}
                          accessibilityLabel={t("tidyRules.editor.useCurrentFolder")}
                          onPress={() => updateEditingStepMoveBaseDir("")}
                        />
                      </If>
                      <extension.ui.Button
                        label={t("tidyRules.editor.browse")}
                        icon="folder-open"
                        variant="outline"
                        size="xs"
                        testID="tidy-action-browse-btn"
                        onPress={() => void pickDestFolderForEditingStep()}
                      />
                    </View>
                    <View class="flex-row flex-wrap items-center gap-1.5 pt-0.5">
                      <extension.ui.Text variant="caption" class="text-muted-foreground">
                        {t("smartCollections.editor.savedQuickAdd")}:
                      </extension.ui.Text>
                      <Each of={customDestQuickFolders()} key={(q) => q.path}>
                        {(q) => (
                          <View class="h-6 flex-row items-center rounded-full border border-border bg-card pl-2 pr-1">
                            <BaseButton
                              tooltip={<extension.ui.TooltipBubble label={q().path} />}
                              accessibilityLabel={q().label}
                              onPress={() => updateEditingStepMoveBaseDir(q().path)}
                              class="h-full flex-row items-center gap-1 pr-1 hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring"
                            >
                              <extension.ui.Text variant="control" class="max-w-[120px] truncate text-foreground">
                                {q().label}
                              </extension.ui.Text>
                            </BaseButton>
                            <BaseButton
                              tooltip={
                                <extension.ui.TooltipBubble
                                  label={t("smartCollections.editor.removeQuickFolder", {
                                    name: q().label,
                                  })}
                                />
                              }
                              accessibilityLabel={t("smartCollections.editor.removeQuickFolder", {
                                name: q().label,
                              })}
                              onPress={() => removeTidyDestQuickFolder(q().path)}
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
                        testID="tidy-dest-quick-add-custom-btn"
                        accessibilityLabel={t("smartCollections.editor.pickQuickFolderTitle")}
                        onPress={() => void pickDestFolderForEditingStep(true)}
                        class="h-6 flex-row items-center gap-1 border border-dashed px-2"
                      >
                        <extension.ui.Icon name="folder-plus" size={10} tone="muted" />
                        <extension.ui.Text variant="caption" class="text-muted-foreground">
                          {t("smartCollections.editor.addQuickFolder")}
                        </extension.ui.Text>
                      </extension.ui.CompactButton>
                    </View>
                  </View>

                  <View class="gap-1.5">
                    <extension.ui.Text class="font-medium text-foreground">
                      {t("tidyRules.editor.subfolderModeLabel")}
                    </extension.ui.Text>
                    <View class="flex-row flex-wrap items-center gap-1.5">
                      <Each of={MOVE_SUBFOLDER_OPTIONS} key={(opt) => opt.id}>
                        {(opt) => {
                          const visible = () =>
                            !opt().requireBase || step().moveBaseDir.trim().length > 0;
                          const active = () => step().moveSubMode === opt().id;
                          return (
                            <If when={visible()}>
                              <extension.ui.CompactButton
                                testID={`tidy-submode-${opt().id}`}
                                selected={active()}
                                accessibilityLabel={t(opt().labelKey)}
                                onPress={() => patchEditingStep({ moveSubMode: opt().id })}
                                class="h-6 border px-2.5 items-center justify-center"
                              >
                                <extension.ui.Text
                                  variant="control" class={`${
                                    active()
                                      ? "font-medium text-foreground"
                                      : "text-muted-foreground"
                                  }`}
                                >
                                  {t(opt().labelKey)}
                                </extension.ui.Text>
                              </extension.ui.CompactButton>
                            </If>
                          );
                        }}
                      </Each>
                    </View>

                    <If when={step().moveSubMode === "date"}>
                      <View class="flex-row flex-wrap items-center gap-x-4 gap-y-1.5 pt-0.5">
                        <View class="flex-row items-center gap-1.5">
                          <extension.ui.Text variant="caption" class="text-muted-foreground">
                            {t("tidyRules.editor.dateSourceLabel")}:
                          </extension.ui.Text>
                          <extension.ui.CompactButton
                            testID="tidy-date-src-now"
                            selected={step().moveDateSource === "now"}
                            accessibilityLabel={t("tidyRules.editor.dateSourceNow")}
                            onPress={() => patchEditingStep({ moveDateSource: "now" })}
                            class="h-6 border px-2 items-center justify-center"
                          >
                            <extension.ui.Text
                              variant="control" class={`${
                                step().moveDateSource === "now"
                                  ? "font-medium text-foreground"
                                  : "text-muted-foreground"
                              }`}
                            >
                              {t("tidyRules.editor.dateSourceNow")}
                            </extension.ui.Text>
                          </extension.ui.CompactButton>
                          <extension.ui.CompactButton
                            testID="tidy-date-src-modified"
                            selected={step().moveDateSource === "modified"}
                            accessibilityLabel={t("tidyRules.editor.dateSourceModified")}
                            onPress={() => patchEditingStep({ moveDateSource: "modified" })}
                            class="h-6 border px-2 items-center justify-center"
                          >
                            <extension.ui.Text
                              variant="control" class={`${
                                step().moveDateSource === "modified"
                                  ? "font-medium text-foreground"
                                  : "text-muted-foreground"
                              }`}
                            >
                              {t("tidyRules.editor.dateSourceModified")}
                            </extension.ui.Text>
                          </extension.ui.CompactButton>
                        </View>

                        <View class="flex-row items-center gap-1.5">
                          <extension.ui.Text variant="caption" class="text-muted-foreground">
                            {t("tidyRules.editor.dateFormatLabel")}:
                          </extension.ui.Text>
                          <extension.ui.CompactButton
                            testID="tidy-date-fmt-ym"
                            selected={step().moveDateFormat === "ym"}
                            accessibilityLabel={t("tidyRules.editor.dateFormatYm")}
                            onPress={() => patchEditingStep({ moveDateFormat: "ym" })}
                            class="h-6 border px-2 items-center justify-center"
                          >
                            <extension.ui.Text
                              variant="control" class={`${
                                step().moveDateFormat === "ym"
                                  ? "font-medium text-foreground"
                                  : "text-muted-foreground"
                              }`}
                            >
                              {t("tidyRules.editor.dateFormatYm")}
                            </extension.ui.Text>
                          </extension.ui.CompactButton>
                          <extension.ui.CompactButton
                            testID="tidy-date-fmt-ymd"
                            selected={step().moveDateFormat === "ymd"}
                            accessibilityLabel={t("tidyRules.editor.dateFormatYmd")}
                            onPress={() => patchEditingStep({ moveDateFormat: "ymd" })}
                            class="h-6 border px-2 items-center justify-center"
                          >
                            <extension.ui.Text
                              variant="control" class={`${
                                step().moveDateFormat === "ymd"
                                  ? "font-medium text-foreground"
                                  : "text-muted-foreground"
                              }`}
                            >
                              {t("tidyRules.editor.dateFormatYmd")}
                            </extension.ui.Text>
                          </extension.ui.CompactButton>
                        </View>
                      </View>
                    </If>

                    <If when={step().moveSubMode === "custom"}>
                      <extension.ui.Input
                        testID="tidy-action-custom-subfolder-input"
                        value={step().moveCustomSubfolder}
                        onChange={(val) => patchEditingStep({ moveCustomSubfolder: val })}
                        placeholder={t("tidyRules.editor.customSubfolderPlaceholder")}
                        accessibilityLabel={t("tidyRules.editor.subModeCustom")}
                        class="h-8"
                      />
                    </If>

                    <extension.ui.Text variant="caption" class="text-muted-foreground">
                      {moveHintKeyForStep(step())}
                    </extension.ui.Text>
                  </View>

                  <View class="flex-row items-center gap-2">
                    <extension.ui.Text variant="caption" class="text-muted-foreground">
                      {t("tidyRules.editor.conflictLabel")}:
                    </extension.ui.Text>
                    <Each of={CONFLICT_POLICIES} key={(cp) => cp}>
                      {(cp) => (
                        <extension.ui.CompactButton
                          selected={step().conflictPolicy === cp()}
                          accessibilityLabel={t(`tidyRules.conflict.${cp()}`)}
                          onPress={() => patchEditingStep({ conflictPolicy: cp() })}
                          class="h-6 border px-2 items-center justify-center"
                        >
                          <extension.ui.Text variant="control" class="text-foreground">
                            {t(`tidyRules.conflict.${cp()}`)}
                          </extension.ui.Text>
                        </extension.ui.CompactButton>
                      )}
                    </Each>
                  </View>
                </View>
              </If>

              <If when={step().kind === "tag"}>
                <View class="flex-row items-center gap-2 py-1">
                  <extension.ui.Text variant="detail" class="text-muted-foreground">
                    {t("tidyRules.editor.pickTagColor")}:
                  </extension.ui.Text>
                  <Each of={extension.api.tags.colors} key={(tc) => tc.id}>
                    {(tc) => (
                      <extension.ui.CompactButton
                        selected={step().tagColor === tc().id}
                        accessibilityLabel={t(`tags.${tc().id}`)}
                        onPress={() => patchEditingStep({ tagColor: tc().id })}
                        kind="swatch"
                        class="size-7 items-center justify-center rounded-full border"
                      >
                        <View
                          style={{ backgroundColor: tc().hex }}
                          class="size-3.5 rounded-full"
                        />
                      </extension.ui.CompactButton>
                    )}
                  </Each>
                </View>
              </If>

              <If when={step().kind === "rename"}>
                <View class="gap-2">
                  <View class="gap-0.5">
                    <extension.ui.Text class="font-medium text-foreground">
                      {t("tidyRules.editor.renameTemplateLabel")}
                    </extension.ui.Text>
                    <extension.ui.Text variant="caption" class="text-muted-foreground">
                      {t("tidyRules.editor.renameTemplateHint")}
                    </extension.ui.Text>
                  </View>
                  <extension.ui.Input
                    value={step().renameTemplate}
                    onChange={(val) => patchEditingStep({ renameTemplate: val })}
                    placeholder="{year}-{month}_{name}"
                    accessibilityLabel={t("tidyRules.editor.renameTemplateLabel")}
                    class="h-8"
                  />
                  <View class="flex-row flex-wrap items-center gap-1.5">
                    <extension.ui.Text variant="caption" class="text-muted-foreground">
                      {t("tidyRules.editor.templatesLabel")}:
                    </extension.ui.Text>
                    <Each of={RENAME_TEMPLATE_PRESETS} key={(p) => p.tpl}>
                      {(preset) => {
                        const active = () => step().renameTemplate.trim() === preset().tpl;
                        return (
                          <extension.ui.CompactButton
                            selected={active()}
                            accessibilityLabel={t(preset().labelKey)}
                            tooltip={<extension.ui.TooltipBubble label={preset().tpl} />}
                            onPress={() => patchEditingStep({ renameTemplate: preset().tpl })}
                            class="h-6 border px-2.5 items-center justify-center"
                          >
                            <extension.ui.Text
                              variant="control" class={`${
                                active() ? "font-medium text-foreground" : "text-muted-foreground"
                              }`}
                            >
                              {t(preset().labelKey)}
                            </extension.ui.Text>
                          </extension.ui.CompactButton>
                        );
                      }}
                    </Each>
                  </View>
                </View>
              </If>

              <If when={step().kind === "extract"}>
                <View class="gap-2">
                  <View class="gap-0.5">
                    <extension.ui.Text class="font-medium text-foreground">
                      {t("tidyRules.editor.extractDestLabel")}
                    </extension.ui.Text>
                    <extension.ui.Text variant="caption" class="text-muted-foreground">
                      {t("tidyRules.editor.extractDestHint")}
                    </extension.ui.Text>
                  </View>
                  <extension.ui.Input
                    value={step().extractDestTemplate}
                    onChange={(val) => patchEditingStep({ extractDestTemplate: val })}
                    placeholder="{name}"
                    accessibilityLabel={t("tidyRules.editor.extractDestLabel")}
                    class="h-8"
                  />
                  <View class="flex-row flex-wrap items-center gap-1.5">
                    <extension.ui.Text variant="caption" class="text-muted-foreground">
                      {t("tidyRules.editor.templatesLabel")}:
                    </extension.ui.Text>
                    <Each of={EXTRACT_TEMPLATE_PRESETS} key={(p) => p.tpl}>
                      {(preset) => {
                        const active = () => step().extractDestTemplate.trim() === preset().tpl;
                        return (
                          <extension.ui.CompactButton
                            selected={active()}
                            accessibilityLabel={t(preset().labelKey)}
                            tooltip={<extension.ui.TooltipBubble label={preset().tpl} />}
                            onPress={() => patchEditingStep({ extractDestTemplate: preset().tpl })}
                            class="h-6 border px-2.5 items-center justify-center"
                          >
                            <extension.ui.Text
                              variant="control" class={`${
                                active() ? "font-medium text-foreground" : "text-muted-foreground"
                              }`}
                            >
                              {t(preset().labelKey)}
                            </extension.ui.Text>
                          </extension.ui.CompactButton>
                        );
                      }}
                    </Each>
                  </View>
                  <View class="flex-row items-center gap-2">
                    <extension.ui.Switch size="sm"
                      checked={step().trashArchiveAfter}
                      onCheckedChange={(checked) =>
                        patchEditingStep({ trashArchiveAfter: checked })
                      }
                      accessibilityLabel={t("tidyRules.editor.trashArchiveAfter")}
                    />
                    <extension.ui.Text class="text-foreground">
                      {t("tidyRules.editor.trashArchiveAfter")}
                    </extension.ui.Text>
                  </View>
                </View>
              </If>

              <If when={step().kind === "trash"}>
                <extension.ui.Text variant="detail" class="text-muted-foreground">
                  {t("tidyRules.editor.trashSafetyNote")}
                </extension.ui.Text>
              </If>

              {/* Step-level live example preview */}
              <View class="flex-row items-start gap-1.5 rounded-(--radius) bg-muted/60 px-2.5 py-2">
                <extension.ui.Icon name="eye" size={12} tone="primary" class="mt-0.5 shrink-0" />
                <extension.ui.Text variant="caption" class="shrink-0 leading-4 text-muted-foreground">
                  {t("tidyRules.editor.previewExample")}:
                </extension.ui.Text>
                <extension.ui.Text variant="control" class="min-w-0 flex-1 leading-4 font-medium text-foreground">
                  {editingStepPreviewText()}
                </extension.ui.Text>
              </View>

              <If when={cur().error}>
                {(msg) => (
                  <View class="flex-row items-center gap-2 rounded-(--radius) border border-destructive/40 bg-destructive/10 px-3 py-2">
                    <extension.ui.Icon name="alert-circle" size={14} tone="destructive" class="shrink-0" />
                    <extension.ui.Text variant="detail" class="flex-1 text-destructive">{msg()}</extension.ui.Text>
                  </View>
                )}
              </If>
            </View>
          );
        }}
      </If>
    </extension.ui.Dialog>

    <extension.ui.Dialog
      open={Boolean(pendingDeleteTidyRule())}
      onOpenChange={(open) => {
        if (!open) cancelDeleteTidyRule();
      }}
      title={t("tidyRules.deleteConfirmTitle")}
      description={
        pendingDeleteTidyRule()
          ? t("tidyRules.deleteConfirmDesc", {
              name: tidyRuleDisplayName(pendingDeleteTidyRule()!),
            })
          : ""
      }
      width={420}
      testID="tidy-delete-confirm-dialog"
      footer={
        <>
          <extension.ui.Button
            label={t("common.cancel")}
            variant="ghost"
            size="sm"
            onPress={cancelDeleteTidyRule}
          />
          <extension.ui.Button
            testID="tidy-delete-confirm-btn"
            label={t("common.delete")}
            variant="danger"
            size="sm"
            onPress={confirmDeleteRule}
          />
        </>
      }
    />
    </>
  );
}
