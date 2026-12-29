import { extension } from "./plugin";
import { t } from "./i18n";
import { gitVisibleBadgeFor } from "./gitStatus";
import type { GitStatusKind } from "./gitTypes";
// Fluent TortoiseGit-style bottom-left status overlay badges rendered from unified 16x16 SVGs.
// All layers (halo, filled badge shape, and optically-centered glyph) share one exact 0..16 coordinate
// space so icons stay razor-sharp and dead-center at every size without CSS border drift.
import { colorScheme, View } from "nsh";

function svg16(body: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">${body}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

// Shared outer halo & filled badge silhouettes in exact 16x16 coordinates.
const CIRCLE_HALO_SVG = svg16(`<circle cx="8" cy="8" r="7.5" fill="currentColor"/>`);
const CIRCLE_FILL_SVG = svg16(`<circle cx="8" cy="8" r="6.35" fill="currentColor"/>`);

const TRIANGLE_HALO_SVG = svg16(
  `<path d="M6.75 1.8C7.3 0.85 8.7 0.85 9.25 1.8L14.85 11.95C15.38 12.92 14.68 14.1 13.58 14.1H2.42C1.32 14.1 0.62 12.92 1.15 11.95L6.75 1.8Z" fill="currentColor"/>`,
);
const TRIANGLE_FILL_SVG = svg16(
  `<path d="M7.12 2.95C7.51 2.25 8.49 2.25 8.88 2.95L13.68 11.65C14.05 12.32 13.57 13.15 12.8 13.15H3.2C2.43 13.15 1.95 12.32 2.32 11.65L7.12 2.95Z" fill="currentColor"/>`,
);

// Optically centered inner glyphs sized cleanly inside the r=6.35 circle (or triangle centroid).
const GLYPH_SVG: Record<Exclude<GitStatusKind, "none">, string> = {
  clean: svg16(
    `<path d="M5.05 8.25L7.05 10.25L11.15 5.9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  ),
  modified: svg16(
    `<rect x="7.1" y="4.35" width="1.8" height="4.55" rx="0.9" fill="currentColor"/><circle cx="8" cy="11.05" r="1.0" fill="currentColor"/>`,
  ),
  conflict: svg16(
    `<rect x="7.18" y="5.65" width="1.64" height="3.75" rx="0.82" fill="currentColor"/><circle cx="8" cy="11.15" r="0.92" fill="currentColor"/>`,
  ),
  added: svg16(
    `<rect x="7.15" y="4.65" width="1.7" height="6.7" rx="0.85" fill="currentColor"/><rect x="4.65" y="7.15" width="6.7" height="1.7" rx="0.85" fill="currentColor"/>`,
  ),
  deleted: svg16(`<rect x="4.7" y="7.15" width="6.6" height="1.7" rx="0.85" fill="currentColor"/>`),
  untracked: svg16(
    `<path d="M6.25 6.4C6.25 5.3 7.05 4.55 8.1 4.55C9.15 4.55 9.9 5.15 9.9 6.05C9.9 6.75 9.45 7.2 8.8 7.6C8.25 7.92 8 8.25 8 8.85" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round"/><circle cx="8" cy="11.15" r="0.95" fill="currentColor"/>`,
  ),
  ignored: svg16(`<rect x="4.7" y="7.15" width="6.6" height="1.7" rx="0.85" fill="currentColor"/>`),
};

const BADGE_COLORS: Record<Exclude<GitStatusKind, "none">, [string, string]> = {
  clean: ["#10893e", "#2da44e"],
  modified: ["#d9383a", "#ef5350"],
  conflict: ["#d97706", "#f59e0b"],
  added: ["#0f766e", "#14b8a6"],
  deleted: ["#d9383a", "#ef5350"],
  untracked: ["#0078d4", "#3898ff"],
  ignored: ["#8a8a8a", "#6e6e6e"],
};

/** Returns a localized human-readable label for a Git badge status kind. */
export function gitStatusLabel(status: GitStatusKind): string {
  switch (status) {
    case "clean":
      return t("git.status.clean");
    case "modified":
      return t("git.status.modified");
    case "added":
      return t("git.status.added");
    case "deleted":
      return t("git.status.deleted");
    case "untracked":
      return t("git.status.untracked");
    case "conflict":
      return t("git.status.conflict");
    case "ignored":
      return t("git.status.ignored");
    default:
      return "";
  }
}

/** Standalone Fluent Git status badge (also reused in the Settings legend). */
export function GitStatusGlyph(props: {
  status: Exclude<GitStatusKind, "none">;
  badgeSize?: number;
  withHalo?: boolean;
}) {
  const size = () => props.badgeSize ?? 14;
  const isTriangle = () => props.status === "conflict";
  const haloSvg = () => (isTriangle() ? TRIANGLE_HALO_SVG : CIRCLE_HALO_SVG);
  const fillSvg = () => (isTriangle() ? TRIANGLE_FILL_SVG : CIRCLE_FILL_SVG);

  return (
    <View
      accessibilityElementsHidden
      class="relative items-center justify-center"
      style={{ width: size(), height: size() }}
    >
      <If when={props.withHalo}>
        <View style={{ position: "absolute", left: 0, top: 0 }}>
          <extension.ui.SvgIcon icon={haloSvg()} size={size()} class="text-card opacity-90" />
        </View>
      </If>
      <View style={{ position: "absolute", left: 0, top: 0 }}>
        <extension.ui.SvgIcon icon={fillSvg()} size={size()} class={"text-[" + BADGE_COLORS[props.status][colorScheme() === "dark" ? 1 : 0] + "]"} />
      </View>
      <View style={{ position: "absolute", left: 0, top: 0 }}>
        <extension.ui.SvgIcon icon={GLYPH_SVG[props.status]} size={size()} class="text-white" />
      </View>
    </View>
  );
}

/**
 * TortoiseGit-style bottom-left overlay badge anchored to an icon or thumbnail container.
 * Renders nothing when Git overlays are disabled or the path has no visible status.
 */
export function GitStatusBadgeOverlay(props: { path: string; iconSize?: number }) {
  const status = () => gitVisibleBadgeFor(props.path);
  const metrics = () => {
    const sz = props.iconSize ?? 16;
    if (sz <= 20) {
      // 10px viewBox => crisp ~8px colored disk + subtle 0.7px halo, sitting neatly on bottom-left.
      return { size: 10, left: -1, bottom: -1 };
    }
    if (sz <= 44) {
      return { size: 15, left: -1, bottom: -1 };
    }
    return { size: 18, left: 0, bottom: 0 };
  };

  return (
    <If when={status() !== "none" ? (status() as Exclude<GitStatusKind, "none">) : undefined}>
      {(kind) => (
        <View
          accessibilityElementsHidden
          class="pointer-events-none"
          style={{
            position: "absolute",
            left: metrics().left,
            bottom: metrics().bottom,
          }}
        >
          <GitStatusGlyph status={kind()} badgeSize={metrics().size} withHalo />
        </View>
      )}
    </If>
  );
}
