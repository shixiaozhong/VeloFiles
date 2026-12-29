import { extension } from "./plugin";
import { t } from "./i18n";
import {
  duplicateSmartCollection,
  openEditSmartCollectionDialog,
  requestDeleteSmartCollection,
  resetDefaultSmartCollections,
  smartCollections,
  smartViewPath,
} from "./smartCollections";
import { formatSmartCollectionSummary, smartCollectionDisplayName } from "../../../shared/rules/conditions";
// Smart Collections (`smart://`) list rendered inside the Sidebar Favorites/Tags/Smart tabbed section.
import { View } from "nsh";
import { Button as BaseButton } from "nsh/base";

export function SidebarSmartList() {
  return (
    <View testID="sidebar-smart-section" class="gap-0.5 pt-0.5">
      <If
        when={smartCollections().length > 0}
        else={
          <View class="gap-1 px-2 py-1">
            <extension.ui.Text variant="caption" class="text-muted-foreground">
              {t("smartCollections.sidebarEmpty")}
            </extension.ui.Text>
            <BaseButton
              testID="sidebar-smart-reset-btn"
              accessibilityLabel={t("smartCollections.resetDefaults")}
              onPress={resetDefaultSmartCollections}
              style={extension.api.theme.rowShape()}
              class={`h-6 self-start flex-row items-center gap-1 px-1.5 ${extension.api.theme.rowFeedback()}`}
            >
              <extension.ui.Icon name="rotate-ccw" size={11} tone="primary" />
              <extension.ui.Text variant="control" class="font-medium text-primary">
                {t("smartCollections.resetDefaults")}
              </extension.ui.Text>
            </BaseButton>
          </View>
        }
      >
        <Each of={smartCollections()} key={(col) => col.id}>
          {(col) => {
            const targetPath = () => smartViewPath(col().id);
            const active = () => extension.api.workspace.currentDirectory() === targetPath();
            const label = () => smartCollectionDisplayName(col());
            const tip = () => formatSmartCollectionSummary(col());
            return (
              <extension.ui.ContextMenu
                trigger={
                  <BaseButton
                    selected={active()}
                    accessibilityLabel={label()}
                    testID={`sidebar-smart-${col().id}`}
                    onPress={() => extension.api.workspace.navigate(targetPath())}
                    style={extension.api.theme.navigationStyle()}
                    focusVisibleStyle={extension.api.theme.focusRing()}
                    class={`h-7 flex-row items-center gap-2 px-2 ${extension.api.theme.rowFeedback(active())}`}
                  >
                    <extension.ui.Icon
                      name={col().icon}
                      size={14}
                      tone={active() ? "primary" : "muted"}
                    />
                    <extension.ui.TruncatedText
                      text={label()}
                      class={`flex-1 truncate ${
                        active()
                          ? "font-semibold text-foreground"
                          : "text-sidebar-foreground"
                      }`}
                    />
                    <extension.ui.TooltipBubble label={tip()} />
                  </BaseButton>
                }
              >
                <extension.ui.MenuItem
                  label={t("common.open")}
                  icon="folder-open"
                  onSelect={() => extension.api.workspace.navigate(targetPath())}
                />
                <extension.ui.MenuItem
                  label={t("common.openInNewTab")}
                  icon="plus"
                  onSelect={() => extension.api.workspace.openTab(targetPath())}
                />
                <extension.ui.MenuItem
                  label={t("common.openInNewWindow")}
                  icon="app-window"
                  onSelect={() => extension.api.window.open({ initialPath: targetPath() })}
                />
                <extension.ui.MenuSeparator />
                <extension.ui.MenuItem
                  label={t("smartCollections.editRules")}
                  icon="sliders-horizontal"
                  onSelect={() => openEditSmartCollectionDialog(col().id)}
                />
                <extension.ui.MenuItem
                  label={t("smartCollections.duplicate")}
                  icon="copy"
                  onSelect={() => {
                    const copy = duplicateSmartCollection(col().id);
                    if (copy) extension.api.workspace.navigate(smartViewPath(copy.id));
                  }}
                />
                <extension.ui.MenuSeparator />
                <extension.ui.MenuItem
                  label={t("common.delete")}
                  icon="trash-2"
                  destructive
                  onSelect={() => requestDeleteSmartCollection(col().id)}
                />
              </extension.ui.ContextMenu>
            );
          }}
        </Each>
      </If>
    </View>
  );
}
