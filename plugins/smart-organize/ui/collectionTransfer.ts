import { extension } from "./plugin";
import type { SmartCollection } from "../../../shared/rules/conditions";
import { t } from "./i18n";

interface CollectionService {
  smartCollections(): SmartCollection[];
  importSmartCollectionsData(items: unknown[], mode: "merge" | "replace"): number;
}
function collections() {
  return extension.api.services.resolve<CollectionService>("collections", "^1.0.0");
}
export const smartCollections = () => collections()?.smartCollections() ?? [];
export function importSmartCollectionsData(items: unknown[], mode: "merge" | "replace") {
  const target = collections();
  if (!target) throw new Error(t("tidyRules.transfer.unavailable"));
  return target.importSmartCollectionsData(items, mode);
}
