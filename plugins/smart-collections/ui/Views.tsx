import { extension } from "./plugin";
import { t } from "./i18n";
import {
  openCreateSmartCollectionDialog,
  smartCollectionsDefaultRecursive,
  smartCollectionsMaxDepth,
  smartCollectionForPath,
  smartIdFromPath,
  openEditSmartCollectionDialog,
} from "./smartCollections";
import { smartCollectionsEnabled } from "./provider";
import { nextConditionId } from "../../../shared/rules/conditions";
export function SaveFilter() {
  return (
    <If
      when={
        smartCollectionsEnabled() &&
        extension.api.workspace.searchQuery().trim().length > 0 &&
        extension.api.workspace.searchScope() === "folder" &&
        !extension.api.workspace.isVirtual(extension.api.workspace.currentDirectory())
      }
    >
      <extension.ui.IconButton
        testID="save-filter-smart-btn"
        icon="sparkles"
        size="xs"
        tooltip={t("smartCollections.saveFilterTooltip")}
        accessibilityLabel={t("smartCollections.saveFilterTooltip")}
        onPress={() => {
          const q = extension.api.workspace.searchQuery().trim();
          const dir = extension.api.workspace.currentDirectory();
          openCreateSmartCollectionDialog({
            name: q,
            icon: "sparkles",
            roots: [dir],
            recursive: smartCollectionsDefaultRecursive(),
            maxDepth: smartCollectionsMaxDepth(),
            matchMode: "all",
            conditions: [
              {
                id: nextConditionId(),
                field: "name",
                op: "contains",
                value: q,
                caseSensitive: false,
              },
            ],
          });
        }}
        class="size-5 rounded-full"
      />
    </If>
  );
}

export function CollectionEmpty(props: { path: string }) {
  return (
    <extension.ui.EmptyState
      icon={smartCollectionForPath(props.path)?.icon ?? "sparkles"}
      title={
        smartCollectionForPath(props.path)
          ? t("smartCollections.emptyTitle")
          : t("smartCollections.missingTitle")
      }
      description={
        smartCollectionForPath(props.path)
          ? t("smartCollections.emptyDesc")
          : t("smartCollections.missingDesc")
      }
      action={
        smartIdFromPath(props.path) &&
        smartCollectionForPath(props.path) ? (
          <extension.ui.Button
            label={t("smartCollections.editRules")}
            icon="sliders-horizontal"
            variant="outline"
            size="sm"
            onPress={() =>
              openEditSmartCollectionDialog(
                smartIdFromPath(props.path)!,
              )
            }
          />
        ) : undefined
      }
    />
  );
}
