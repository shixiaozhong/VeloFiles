/** Limit plugin results to immediate children or the requested subtree depth.
 * Reject ambiguous components before Windows can normalize them. */
export function inSmartScope(path: string, root: string, depth: number) {
  const base = root.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  const full = path.replace(/\//g, "\\");
  if (!base || !full.toLowerCase().startsWith(base + "\\")) return false;
  const parts = full.slice(base.length + 1).split("\\");
  return parts.length <= depth && parts.every((part) =>
    !!part && !/[. ]$|[:*?"<>|\x00-\x1f]/.test(part));
}
