import { extension } from "./plugin";
import { t } from "./i18n";
import { tidyTagsMatch } from "./tidyQuery";
export interface TidySnapshot {
  stamp: string;
}

// file_stamp is volume-fileId-size-mtime. Edits change the latter two
// fields, but only replacement should count as a new arrival.
export function tidyFileIdentity(stamp: string): string {
  return stamp.split("-", 2).join("-");
}

export async function assertTidySource(path: string, stamp: string) {
  if (!stamp || (await extension.api.fs.fileStamps([path]))[0] !== stamp) {
    throw new Error(t("tidyRules.stale"));
  }
}

export async function moveTidyFile(from: string, to: string, stamp: string): Promise<string> {
  const next = await extension.api.fs.moveFile(from, to, stamp);
  if (!next) throw new Error(t("tidyRules.stale"));
  return next;
}

export async function confirmedTidyPaths(
  items: ReadonlyMap<string, string>, expectedTags?: ReadonlyMap<string, string>,
) {
  const paths = [...items.keys()];
  const stamps = await extension.api.fs.fileStamps(paths);
  return paths.filter((path, i) => !!stamps[i] && stamps[i] === items.get(path) &&
    tidyTagsMatch(path, expectedTags?.get(path)));
}
