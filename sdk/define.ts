import type { PluginAPI, VeloFilesAPI } from "./velofiles";

/** Each bundled extension owns one context. No application singleton or module augmentation. */
export function definePlugin(id: string) {
  let current: PluginAPI | undefined;
  function context() {
    if (!current) throw new Error("Plugin has not registered: " + id);
    return current;
  }
  return {
    id,
    get api() { return context(); },
    get ui() { return context().ui.controls; },
    activate(setup: (api: PluginAPI) => void) {
      return (host: VeloFilesAPI) => host.register(id, (api) => {
        const previous = current;
        current = api;
        try { setup(api); } catch (err) { current = previous; throw err; }
      });
    },
  };
}
