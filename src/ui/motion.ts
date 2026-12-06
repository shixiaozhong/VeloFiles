// Shared motion tokens and reusable class presets (see DESIGN.md).

export const MOTION = {
  instant: 120,
  fast: 180,
  base: 240,
  slow: 360,
} as const;

export const MOTION_CLASSES = {
  /** Crisp native hover state without color-transition lag during Light/Dark theme switches. */
  hoverWash: "",
  /** Button tactile press feedback (transform-only so theme switches snap atomically without flashing). */
  buttonPress:
    "transition-transform duration-150 active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100",
  /** Icon button tactile press feedback (transform-only so theme switches snap atomically without flashing). */
  iconButtonPress:
    "transition-transform duration-150 active:scale-[0.95] motion-reduce:transition-none motion-reduce:active:scale-100",
  /** Shared popup surface (Menu, ContextMenu, Popover). */
  popupSurface:
    "min-w-44 rounded-(--radius) border border-border bg-popover p-1 shadow-lg transition-opacity duration-100 motion-reduce:transition-none",
  popupStarting: "opacity-0 scale-95 -translate-y-1",
  popupEnding: "opacity-0 scale-95",
} as const;
