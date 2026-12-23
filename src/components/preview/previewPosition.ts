import type { Point, Size } from "nsh";
import type { DataTableSort } from "nsh/base";

export interface PreviewPosition {
  offset: Point;
  sort?: DataTableSort | null;
  order?: string[];
  widths?: Record<string, number>;
}

// Session-only: keep no file contents and write no paths to settings.
const recent = new Map<string, PreviewPosition>();

export function previewPosition(revision: string): PreviewPosition {
  const position = recent.get(revision) ?? { offset: { x: 0, y: 0 } };
  recent.delete(revision);
  recent.set(revision, position);
  if (recent.size > 64) recent.delete(recent.keys().next().value!);
  return position;
}

// Both native controls report their first usable viewport after layout.
// Restore only then, before its initial zero offset overwrites the saved one.
export function rememberScroll(position: PreviewPosition, restore: (point: Point) => void) {
  let initial = true;
  return ({ offset, size, contentSize }: { offset: Point; size: Size; contentSize: Size }) => {
    if (!size.width || !size.height) return;
    if (initial) {
      initial = false;
      const x = Math.max(0, Math.min(position.offset.x, contentSize.width - size.width));
      const y = Math.max(0, Math.min(position.offset.y, contentSize.height - size.height));
      if (x || y) {
        position.offset = { x, y };
        restore(position.offset);
        return;
      }
    }
    position.offset = offset;
  };
}
