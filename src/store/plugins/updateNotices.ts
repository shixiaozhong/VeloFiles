import { computed } from "nsh";
import { officialCatalog } from "./catalog";
import { installedPlugins } from "./registry";
import { recordSeenUpdates, seenPluginUpdates } from "./settings";
import { hasNewerPlugin } from "./updates";

// Seeing a release only clears the notification. The update itself stays available.
const unread = computed(() => {
  const installed = new Map(installedPlugins().map(({ id, manifest }) => [id, manifest.version]));
  const seen = seenPluginUpdates();
  return officialCatalog().filter((item) => {
    const version = installed.get(item.id);
    return version && hasNewerPlugin(version, item) &&
      (!seen[item.id] || hasNewerPlugin(seen[item.id], item));
  });
});

export const unreadPluginUpdateCount = () => unread().length;
export const markPluginUpdatesSeen = () => recordSeenUpdates(unread());
