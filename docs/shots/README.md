# VeloFiles Website Screenshots

Drop real VeloFiles screenshots here whenever you are ready to replace the built-in interactive HTML UI previews.

Recommended filenames (2x crisp `.webp` or `.png`, 16:10 or 16:9 desktop window captures):

- `workspace-light.webp` / `workspace-dark.webp` — Tabbed workspace, Dual Pane & File Shelf
- `preview-light.webp` / `preview-dark.webp` — Spacebar Quick Look & interactive 3D / `.3mf` preview
- `disktree-light.webp` / `disktree-dark.webp` — DiskTree treemap & storage analyzer
- `launcher-light.webp` / `launcher-dark.webp` — Quick Launcher (`Alt+Space`) & full-disk search

Then open `docs/app.js` and set the paths inside `SHOT_IMAGES` (e.g. `workspace: { light: './shots/workspace-light.webp', dark: './shots/workspace-dark.webp' }`). The page will automatically swap that tab from the live HTML preview to your screenshot and match the active light/dark theme.
