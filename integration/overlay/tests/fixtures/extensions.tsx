import { effect, mount, signal, View } from "nsh";
import { Button, Text } from "../../src/ui";
import { reconcileFeatures } from "../../src/store/plugins/extensions/kernel";
import { ExtensionButtons, PluginViews } from "../../src/components/ExtensionSlots";
import { pluginsHydrated } from "../../src/store/plugins";
// This isolated registry fixture supplies its own in-memory registrations.
import { setPluginPreference as setPluginEnabled } from "../../src/store/plugins/settings";
import {
  emit, createAPI, previewFor, setReady, settingsPanel, visibleCommands,
} from "../../src/store/plugins/extensions/registry";
import imageTools from "../../plugins/image-tools/ui/Extension";

const events = signal(0);
const result = signal("");
let stale: (() => number) | undefined;
const starts = signal(0);
const stops = signal(0);
const id = "official.image-tools";
const api = createAPI();
let dispose = () => {};
function update() {
  const previous = dispose;
  dispose = api.register(id, (plugin) => {
    plugin.services.provide("counter", "1.2.0", { read: () => events() });
    plugin.events.on("file.created", () => events.update((v) => v + 1));
    plugin.ui.registerView({ id: "counter", slot: "statusbar.right", render: () => <Text>{"Count " + events()}</Text> });
    const command = { id: "demo", label: () => "Toolbar demo", async run() {
      const service = plugin.services.resolve<{ read(): number }>("counter", "^1.1.0")!;
      stale = service.read;
      if (plugin.services.resolve("counter", "^2.0.0")) throw new Error("Wrong version");
      await plugin.storage.set("count", service.read());
      result.set("Stored " + await plugin.storage.get("count"));
    } };
    plugin.services.provide("greeting", "1.0.0", { text: "Injected" });
    plugin.ui.registerView({
      id: "greeting", slot: "search.actions",
      render: () => <Text>{plugin.services.resolve<{ text: string }>("greeting", "^1.0.0")?.text}</Text>,
    });
    plugin.contribute({
      start() { starts.update((value) => value + 1); },
      stop() { stops.update((value) => value + 1); },
    });
    plugin.ui.registerToolbar(command);
    plugin.commands.register(command);
    plugin.ui.registerSidebar(command);
    plugin.ui.registerContextMenu(command, ["file"]);
    plugin.ui.registerView({ id: "status", slot: "statusbar.left", render: () => <Text>Extension status</Text> });
    plugin.ui.registerPreview([".DEMO"], () => <Text>Demo preview</Text>);
  });
  previous();
}

mount(() => {
  effect(() => { void reconcileFeatures(); });
  void pluginsHydrated.then(() => {
    dispose = imageTools(api);
    setReady(id, 7);
  });
  return (
    <View class="flex-1 gap-3 bg-background p-4">
      <View class="flex-row gap-2">
        <Button label="Disable" onPress={() => setPluginEnabled(id, false)} />
        <Button label="Enable" onPress={() => setPluginEnabled(id, true)} />
        <Button label="Update" onPress={update} />
        <Button label="Remove" onPress={() => dispose()} />
      </View>
      <If when={settingsPanel(id)}>{(panel) => panel().render()}</If>
      <ExtensionButtons slot="toolbar" />
      <PluginViews slot="statusbar.left" />
      <PluginViews slot="statusbar.right" />
      <Text>{result() + " events " + events()}</Text>
      <Button label="Signal" onPress={() => emit("file.created", "demo")} />
      <Button label="Check stale" onPress={() => {
        try { stale?.(); result.set("Leak"); } catch { result.set("Blocked"); }
      }} />
      <PluginViews slot="search.actions" />
      <Text>{"Lifecycle " + starts() + "/" + stops()}</Text>
      <If when={previewFor("demo") && visibleCommands("context", "file").length === 1 &&
          visibleCommands("sidebar").length === 1 && visibleCommands("command").length === 1 &&
          !visibleCommands("context", "dir").length}>
        <Text>Slots ready</Text>
      </If>
    </View>
  );
});
