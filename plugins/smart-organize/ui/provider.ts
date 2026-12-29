import { extension } from "./plugin";
export const tidyEnabled = () => extension.api.enabled() &&
  extension.api.hasPermission("fs:read") && extension.api.hasPermission("fs:write");
export const activeOrganizerPlugin = () => tidyEnabled() ? extension.api : null;
