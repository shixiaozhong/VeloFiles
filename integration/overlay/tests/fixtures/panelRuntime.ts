import { primeDomainFixtures } from "./plugins";
import { setReady } from "../../src/store/plugins/extensions/registry";
import { pluginsHydrated } from "../../src/store/plugins/registry";
import { panels } from "./panelInventory";

primeDomainFixtures();
export const ready = pluginsHydrated.then(() => {
  for (const m of panels) setReady(m.id, m.ui.build);
});
