import type { ViewContext, ViewSlot } from "../../sdk/platform";
import { cleanup, effect } from "nsh";
import { t } from "../i18n";
import { showNotice } from "../store/actionsCore";
import type { PluginActionContext } from "../store/plugins/types";
import {
  activeExtensions, closeExtensionDialog, extensionDialog, visibleCommands, viewsFor,
} from "../store/plugins/extensions/registry";
import { Button, Dialog, Menu, MenuItem } from "../ui";

async function run(command: ReturnType<typeof visibleCommands>[number]) {
  try {
    await command.run();
  } catch (error) {
    showNotice(error instanceof Error ? error.message : String(error), true);
  }
}

export function ExtensionButtons(props: { slot: "toolbar" | "sidebar" }) {
  return (
    <Each of={visibleCommands(props.slot)} key={(c) => c.key}>
      {(c) => (
        <Button label={c().label()} variant="ghost" size="xs" onPress={() => void run(c())} />
      )}
    </Each>
  );
}

export function ExtensionMenu(props: { context?: PluginActionContext }) {
  return (
    <Each of={visibleCommands(props.context ? "context" : "command", props.context)} key={(c) => c.key}>
      {(c) => <MenuItem label={c().label()} icon="puzzle" onSelect={() => void run(c())} />}
    </Each>
  );
}

export function ExtensionCommands() {
  return (
    <If when={visibleCommands("command").length > 0}>
      <Menu trigger={<Button icon="puzzle" label={t("fileList.pluginActions")} variant="ghost" size="xs" />}>
        <ExtensionMenu />
      </Menu>
    </If>
  );
}

export function ExtensionDialog(props: { windowId: string }) {
  const current = () => {
    const dialog = extensionDialog();
    return dialog?.window === props.windowId && activeExtensions().includes(dialog.owner) ? dialog : null;
  };
  effect(() => {
    if (extensionDialog()?.window === props.windowId && !current()) closeExtensionDialog();
  });
  cleanup(() => {
    if (extensionDialog()?.window === props.windowId) closeExtensionDialog();
  });
  return (
    <If when={current()}>
      {(dialog) => (
        <Dialog open={true} title={dialog().title()} onOpenChange={(open) => { if (!open) closeExtensionDialog(); }}>
          {dialog().render(closeExtensionDialog)}
        </Dialog>
      )}
    </If>
  );
}

export function PluginViews(props: ViewContext & { slot: ViewSlot }) {
  return (
    <Each of={viewsFor(props.slot, props)} key={(item) => item.key}>
      {(item) => item().render(props)}
    </Each>
  );
}
