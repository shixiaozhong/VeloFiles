import { extension } from "./plugin";
import { signal } from "nsh";

export type PreviewModel3dCamera = "iso" | "front" | "top" | "right";
export type PreviewModel3dBackground = "theme" | "light" | "dark";
export type PreviewModel3dColor = "blue" | "clay" | "amber" | "teal" | "silver";
export type PreviewModel3dProjection = "perspective" | "orthographic";
export type PreviewModel3dDetail = "fast" | "balanced" | "high" | "original";

export function model3dMaxTrisForDetail(detail: PreviewModel3dDetail): number {
  switch (detail) {
    case "fast":
      return 150_000;
    case "high":
      return 600_000;
    case "original":
      return 0;
    default:
      return 280_000;
  }
}
export interface Model3dViewportTheme {
  cssBg: string;
  clearRgb: readonly [number, number, number];
}

export const MODEL3D_VIEWPORT_LIGHT: Model3dViewportTheme = {
  cssBg: "#f4f5f8",
  clearRgb: [0.955, 0.962, 0.975],
};

export const MODEL3D_VIEWPORT_DARK: Model3dViewportTheme = {
  cssBg: "#25272d",
  clearRgb: [0.145, 0.155, 0.175],
};

export function getModel3dViewportTheme(dark: boolean): Model3dViewportTheme {
  return dark ? MODEL3D_VIEWPORT_DARK : MODEL3D_VIEWPORT_LIGHT;
}
const _previewDetailsPane3d = signal(false);
const _previewModel3dCamera = signal<PreviewModel3dCamera>("iso");
const _previewModel3dBackground = signal<PreviewModel3dBackground>("theme");
const _previewModel3dColor = signal<PreviewModel3dColor>("blue");
const _previewModel3dProjection = signal<PreviewModel3dProjection>("perspective");
const _previewModel3dDetail = signal<PreviewModel3dDetail>("balanced");
const _previewModel3dGrid = signal(true);
const _previewModel3dWireframe = signal(false);
const _previewModel3dAutoRotate = signal(false);

export function restorePreferences() {
  const saved = extension.api.settings.read();
  if (typeof saved.previewDetailsPane3d === "boolean") {
    _previewDetailsPane3d.set(saved.previewDetailsPane3d);
  }
  if (
    saved.previewModel3dCamera === "iso" ||
    saved.previewModel3dCamera === "front" ||
    saved.previewModel3dCamera === "top" ||
    saved.previewModel3dCamera === "right"
  ) {
    _previewModel3dCamera.set(saved.previewModel3dCamera);
  }
  if (
    saved.previewModel3dBackground === "theme" ||
    saved.previewModel3dBackground === "light" ||
    saved.previewModel3dBackground === "dark"
  ) {
    _previewModel3dBackground.set(saved.previewModel3dBackground);
  }
  if (
    saved.previewModel3dColor === "blue" ||
    saved.previewModel3dColor === "clay" ||
    saved.previewModel3dColor === "amber" ||
    saved.previewModel3dColor === "teal" ||
    saved.previewModel3dColor === "silver"
  ) {
    _previewModel3dColor.set(saved.previewModel3dColor);
  }
  if (
    saved.previewModel3dProjection === "perspective" ||
    saved.previewModel3dProjection === "orthographic"
  ) {
    _previewModel3dProjection.set(saved.previewModel3dProjection);
  }
  if (
    saved.detail === "fast" ||
    saved.detail === "balanced" ||
    saved.detail === "high" ||
    saved.detail === "original"
  ) {
    _previewModel3dDetail.set(saved.detail);
  }
  if (typeof saved.previewModel3dGrid === "boolean") {
    _previewModel3dGrid.set(saved.previewModel3dGrid);
  }
  if (typeof saved.previewModel3dWireframe === "boolean") {
    _previewModel3dWireframe.set(saved.previewModel3dWireframe);
  }
  if (typeof saved.previewModel3dAutoRotate === "boolean") {
    _previewModel3dAutoRotate.set(saved.previewModel3dAutoRotate);
  }
}

export const previewDetailsPane3d = () => _previewDetailsPane3d();
export const previewModel3dCamera = () => _previewModel3dCamera();
export const previewModel3dBackground = () => _previewModel3dBackground();
export const previewModel3dColor = () => _previewModel3dColor();
export const previewModel3dProjection = () => _previewModel3dProjection();
export const previewModel3dDetail = () => _previewModel3dDetail();
export const previewModel3dGrid = () => _previewModel3dGrid();
export const previewModel3dWireframe = () => _previewModel3dWireframe();
export const previewModel3dAutoRotate = () => _previewModel3dAutoRotate();
export function setPreviewDetailsPane3d(enabled: boolean) {
  if (_previewDetailsPane3d() === enabled) return;
  _previewDetailsPane3d.set(enabled);
  extension.api.settings.set("previewDetailsPane3d", _previewDetailsPane3d());
}

export function setPreviewModel3dCamera(camera: PreviewModel3dCamera) {
  if (_previewModel3dCamera() === camera) return;
  _previewModel3dCamera.set(camera);
  extension.api.settings.set("previewModel3dCamera", _previewModel3dCamera());
}

export function setPreviewModel3dBackground(bg: PreviewModel3dBackground) {
  if (_previewModel3dBackground() === bg) return;
  _previewModel3dBackground.set(bg);
  extension.api.settings.set("previewModel3dBackground", _previewModel3dBackground());
}

export function setPreviewModel3dColor(color: PreviewModel3dColor) {
  if (_previewModel3dColor() === color) return;
  _previewModel3dColor.set(color);
  extension.api.settings.set("previewModel3dColor", _previewModel3dColor());
}

export function setPreviewModel3dProjection(projection: PreviewModel3dProjection) {
  if (_previewModel3dProjection() === projection) return;
  _previewModel3dProjection.set(projection);
  extension.api.settings.set("previewModel3dProjection", _previewModel3dProjection());
}

export function setPreviewModel3dDetail(detail: PreviewModel3dDetail) {
  if (_previewModel3dDetail() === detail) return;
  _previewModel3dDetail.set(detail);
  extension.api.settings.set("detail", _previewModel3dDetail());
}

export function setPreviewModel3dGrid(enabled: boolean) {
  if (_previewModel3dGrid() === enabled) return;
  _previewModel3dGrid.set(enabled);
  extension.api.settings.set("previewModel3dGrid", _previewModel3dGrid());
}

export function setPreviewModel3dWireframe(enabled: boolean) {
  if (_previewModel3dWireframe() === enabled) return;
  _previewModel3dWireframe.set(enabled);
  extension.api.settings.set("previewModel3dWireframe", _previewModel3dWireframe());
}

export function setPreviewModel3dAutoRotate(enabled: boolean) {
  if (_previewModel3dAutoRotate() === enabled) return;
  _previewModel3dAutoRotate.set(enabled);
  extension.api.settings.set("previewModel3dAutoRotate", _previewModel3dAutoRotate());
}
