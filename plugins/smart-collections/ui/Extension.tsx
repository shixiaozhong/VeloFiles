import { extension } from "./plugin";
import { smartCollectionsEnabled } from "./provider";
import {
  smartCollectionDialog,
  closeSmartCollectionDialog,
  pendingDeleteSmartCollection,
  cancelDeleteSmartCollection,
  loadSmartCollections,
  resetSmartCollectionsHydration,
  SMART_VIEW_PREFIX,
  smartCollectionForPath,
  smartCollectionsVersion,
  smartCollectionUsesTags,
  executeSmartCollectionQuery,
  openCreateSmartCollectionDialog,
  smartCollections,
  importSmartCollectionsData,
} from "./smartCollections";
import { SmartCollectionDialog } from "./SmartCollectionDialog";
import { smartCollectionDisplayName } from "../../../shared/rules/conditions";
import { SmartCollectionBanner } from "./SmartCollectionBanner";
import { SidebarSmartList } from "./SidebarSmartSection";
import { SaveFilter, CollectionEmpty } from "./Views";
import { t } from "./i18n";
import { createPanel } from "./Settings";

export default extension.activate((plugin) => {
  plugin.ui.registerSettings(createPanel());
  plugin.services.provide("collections", "1.0.0", { smartCollections, importSmartCollectionsData });
  plugin.ui.registerView({ id: "editor", slot: "window.dialogs", render: SmartCollectionDialog });
  plugin.ui.registerView({ id: "saveFilter", slot: "search.actions", render: SaveFilter });
  plugin.ui.registerView({
    id: "collection", slot: "explorer.banner",
    when: (props) => !!props.path?.startsWith(SMART_VIEW_PREFIX),
    render: (props) => <SmartCollectionBanner path={props.path!} pane={props.pane!} />,
  });
  plugin.contribute({
    available: smartCollectionsEnabled,
    start: loadSmartCollections,
    stop() {
      resetSmartCollectionsHydration();
      closeSmartCollectionDialog();
      cancelDeleteSmartCollection();
    },
    modals: [[pendingDeleteSmartCollection, cancelDeleteSmartCollection], [smartCollectionDialog, closeSmartCollectionDialog]],
    folder: {
      prefix: SMART_VIEW_PREFIX,
      describe(path) {
        const col = smartCollectionForPath(path);
        return {
          title: col ? smartCollectionDisplayName(col) : t("smartCollections.title"),
          icon: col?.icon ?? "sparkles",
          version: smartCollectionsVersion(), usesTags: smartCollectionUsesTags(col),
          roots: col?.roots ?? [], recursive: !!col?.recursive,
        };
      },
      list: executeSmartCollectionQuery,
      empty: (props) => <CollectionEmpty path={props.path} />,
      sidebar: SidebarSmartList,
      title: () => t("sidebar.smartTab"), label: () => t("sidebar.smartTabLabel"),
      addLabel: () => t("smartCollections.newCollection"),
      add: () => openCreateSmartCollectionDialog(),
    },
  });
});
