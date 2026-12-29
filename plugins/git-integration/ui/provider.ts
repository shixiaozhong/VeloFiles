import { extension } from "./plugin";
export const isGitPluginActive = () => extension.api.enabled();
