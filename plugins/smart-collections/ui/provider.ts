import { extension } from "./plugin";
export const smartCollectionsEnabled = () => extension.api.supportsFolder("smart", "collections-v1");
export const activeSmartCollectionsPlugin = () => smartCollectionsEnabled() ? extension.api : null;
