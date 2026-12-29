import { extension } from "./plugin";
import { tidyEnabled } from "./provider";
import {
  loadTidyRules,
  resetTidyRulesHydration,
  closeTidyRuleDialog,
  closeTidyDryRunDialog,
  closeSmartRulesTransferDialog,
  cancelDeleteTidyRule,
  pendingDeleteTidyRule,
  tidyRuleDialog,
  tidyDryRunDialog,
  smartRulesTransferDialog,
  tidyRulesVersion,
  autoWatchTargets,
  organizeSelectedFiles,
} from "./tidyRules";
import {
  stopTidyAutoWatch,
  syncTidyAutoWatch,
  resetTidyWatchBaselines,
  notifyTidyWatchedDirChanges,
} from "./tidyWatch";
import { TidyRuleDialog } from "./TidyRuleDialog";
import { TidyDryRunDialog } from "./TidyDryRunDialog";
import { SmartRulesTransferDialog } from "./SmartRulesTransferDialog";
import { TidyFolderBanner } from "./TidyFolderBanner";
import { tidyAutoWatchEnabled } from "./tidySettings";
import { createPanel } from "./Settings";

export default extension.activate((plugin) => {
  plugin.ui.registerSettings(createPanel(), []);
  plugin.ui.registerView({
    id: "editors", slot: "window.dialogs",
    render: () => <><TidyRuleDialog /><TidyDryRunDialog /><SmartRulesTransferDialog /></>,
  });
  plugin.ui.registerView({
    id: "rules", slot: "explorer.banner",
    when: (props) => !!props.path && !plugin.workspace.isVirtual(props.path),
    render: (props) => <TidyFolderBanner path={props.path!} entryKey={props.entries!.map((e) =>
      [e.name, e.modifiedMs, e.size].join("|")).join("\0")} />,
  });
  plugin.contribute({
    available: tidyEnabled,
    start: loadTidyRules,
    stop() {
      resetTidyRulesHydration();
      stopTidyAutoWatch();
      closeTidyRuleDialog();
      closeTidyDryRunDialog(true);
      closeSmartRulesTransferDialog();
      cancelDeleteTidyRule();
    },
    modals: [
      [pendingDeleteTidyRule, cancelDeleteTidyRule], [tidyRuleDialog, closeTidyRuleDialog],
      [tidyDryRunDialog, closeTidyDryRunDialog], [smartRulesTransferDialog, closeSmartRulesTransferDialog],
    ],
    watches() {
      tidyRulesVersion();
      syncTidyAutoWatch();
      return tidyAutoWatchEnabled() ? autoWatchTargets() : [];
    },
    rebound: resetTidyWatchBaselines,
    changed: notifyTidyWatchedDirChanges,
    async onAction({ action, entries, currentDir, settings }) {
      if (action.effect !== "organize") return false;
      await organizeSelectedFiles(entries, currentDir, String(settings.mode));
      return true;
    },
  });
});
