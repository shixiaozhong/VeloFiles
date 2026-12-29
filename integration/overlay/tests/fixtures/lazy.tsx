import { effect, mount, signal, View } from "nsh";
import { PluginHost } from "plugin-host";
import { installPluginFromArchive } from "../../src/store/plugins/manager";
import { Button, Text } from "../../src/ui";
import { setPluginEnabled, startExtensions, provideTestSources } from "../../src/store/plugins/extensions/runtime";
import { registration, emit, activeExtensions } from "../../src/store/plugins/extensions/registry";
import { reconcileFeatures } from "../../src/store/plugins/extensions/kernel";

const id = "official.batch-number";
const loads = signal(0), stops = signal(0), disposed = signal(0), events = signal(0);
const state = signal("waiting");
const jobs = signal(0);
const tasks: { disposed: boolean }[] = [];
provideTestSources({
  [id](api) {
    loads.update(n => n + 1);
    const release = api.register(id, plugin => {
      plugin.events.on("file.created", () => { events.update(n => n + 1); });
      plugin.contribute({
        start() {
          tasks.push(plugin.tasks.begin());
          const channel = plugin.tasks.channels(5000);
          channel.start("test", {
            open: () => 1, poll: () => null,
            release() { jobs.update(n => n + 1); },
          });
        },
        stop() { stops.update(n => n + 1); },
      });
    });
    return () => { release(); disposed.update(n => n + 1); };
  },
});

function report() {
  if (!registration(id) && (tasks.some(t => !t.disposed) || jobs() !== loads())) {
    state.set("leaked task");
    return;
  }
  emit("file.created", "test");
  state.set([loads(), stops(), disposed(), events(), !!registration(id), activeExtensions().length].join("/"));
}

mount(() => {
  effect(() => { void reconcileFeatures(); });
  void startExtensions().then(report);
  return <View>
    <Text>{state()}</Text>
    <Button label="Update" onPress={() => {
      const file = PluginHost.findLocalPluginAsset(id + "-" + PluginHost.platformArchKey() + ".vfplugin")!;
      void installPluginFromArchive(file, null, undefined, id).then(plugin => {
        if (plugin.enabled || registration(id) || loads()) state.set("unexpected activation");
        else state.set("updated while disabled");
      });
    }} />
    <Button label="Enable" onPress={() => { void setPluginEnabled(id, true).then(report); }} />
    <Button label="Disable" onPress={() => { void setPluginEnabled(id, false).then(report); }} />
    <Button label="Rapid" onPress={() => {
      void setPluginEnabled(id, true);
      void setPluginEnabled(id, false).then(report);
    }} />
  </View>;
});
