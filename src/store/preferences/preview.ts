import type {
  PreviewMarkdownMode,
  PreviewModel3dBackground,
  PreviewModel3dCamera,
  PreviewModel3dColor,
  PreviewModel3dDetail,
  PreviewModel3dProjection,
  PreviewTextLimitKb,
} from "./model";
import {
  _previewSpaceQuickLook,
  _previewMediaAutoPlay,
  _previewMediaMuted,
  _previewMediaLoop,
  _previewCodeWrap,
  _previewMarkdownMode,
  _previewTextMaxKb,
  _previewDetailsPane3d,
  _previewDetailsPaneText,
  _previewModel3dCamera,
  _previewModel3dBackground,
  _previewModel3dColor,
  _previewModel3dProjection,
  _previewModel3dDetail,
  _previewModel3dGrid,
  _previewModel3dWireframe,
  _previewModel3dAutoRotate,
} from "./state";
import { persistPrefs } from "./persistence";

export const previewSpaceQuickLook = () => _previewSpaceQuickLook();
export const previewMediaAutoPlay = () => _previewMediaAutoPlay();
export const previewMediaMuted = () => _previewMediaMuted();
export const previewMediaLoop = () => _previewMediaLoop();
export const previewCodeWrap = () => _previewCodeWrap();
export const previewMarkdownMode = () => _previewMarkdownMode();
export const previewTextMaxKb = () => _previewTextMaxKb();
export const previewDetailsPane3d = () => _previewDetailsPane3d();
export const previewDetailsPaneText = () => _previewDetailsPaneText();
export const previewModel3dCamera = () => _previewModel3dCamera();
export const previewModel3dBackground = () => _previewModel3dBackground();
export const previewModel3dColor = () => _previewModel3dColor();
export const previewModel3dProjection = () => _previewModel3dProjection();
export const previewModel3dDetail = () => _previewModel3dDetail();
export const previewModel3dGrid = () => _previewModel3dGrid();
export const previewModel3dWireframe = () => _previewModel3dWireframe();
export const previewModel3dAutoRotate = () => _previewModel3dAutoRotate();

export function setPreviewSpaceQuickLook(enabled: boolean) {
  if (_previewSpaceQuickLook() === enabled) return;
  _previewSpaceQuickLook.set(enabled);
  persistPrefs();
}

export function setPreviewMediaAutoPlay(enabled: boolean) {
  if (_previewMediaAutoPlay() === enabled) return;
  _previewMediaAutoPlay.set(enabled);
  persistPrefs();
}

export function setPreviewMediaMuted(enabled: boolean) {
  if (_previewMediaMuted() === enabled) return;
  _previewMediaMuted.set(enabled);
  persistPrefs();
}

export function setPreviewMediaLoop(enabled: boolean) {
  if (_previewMediaLoop() === enabled) return;
  _previewMediaLoop.set(enabled);
  persistPrefs();
}

export function setPreviewCodeWrap(enabled: boolean) {
  if (_previewCodeWrap() === enabled) return;
  _previewCodeWrap.set(enabled);
  persistPrefs();
}

export function setPreviewMarkdownMode(mode: PreviewMarkdownMode) {
  if (_previewMarkdownMode() === mode) return;
  _previewMarkdownMode.set(mode);
  persistPrefs();
}

export function setPreviewTextMaxKb(limitKb: PreviewTextLimitKb) {
  if (_previewTextMaxKb() === limitKb) return;
  _previewTextMaxKb.set(limitKb);
  persistPrefs();
}

export function setPreviewDetailsPane3d(enabled: boolean) {
  if (_previewDetailsPane3d() === enabled) return;
  _previewDetailsPane3d.set(enabled);
  persistPrefs();
}

export function setPreviewDetailsPaneText(enabled: boolean) {
  if (_previewDetailsPaneText() === enabled) return;
  _previewDetailsPaneText.set(enabled);
  persistPrefs();
}

export function setPreviewModel3dCamera(camera: PreviewModel3dCamera) {
  if (_previewModel3dCamera() === camera) return;
  _previewModel3dCamera.set(camera);
  persistPrefs();
}

export function setPreviewModel3dBackground(bg: PreviewModel3dBackground) {
  if (_previewModel3dBackground() === bg) return;
  _previewModel3dBackground.set(bg);
  persistPrefs();
}

export function setPreviewModel3dColor(color: PreviewModel3dColor) {
  if (_previewModel3dColor() === color) return;
  _previewModel3dColor.set(color);
  persistPrefs();
}

export function setPreviewModel3dProjection(projection: PreviewModel3dProjection) {
  if (_previewModel3dProjection() === projection) return;
  _previewModel3dProjection.set(projection);
  persistPrefs();
}

export function setPreviewModel3dDetail(detail: PreviewModel3dDetail) {
  if (_previewModel3dDetail() === detail) return;
  _previewModel3dDetail.set(detail);
  persistPrefs();
}

export function setPreviewModel3dGrid(enabled: boolean) {
  if (_previewModel3dGrid() === enabled) return;
  _previewModel3dGrid.set(enabled);
  persistPrefs();
}

export function setPreviewModel3dWireframe(enabled: boolean) {
  if (_previewModel3dWireframe() === enabled) return;
  _previewModel3dWireframe.set(enabled);
  persistPrefs();
}

export function setPreviewModel3dAutoRotate(enabled: boolean) {
  if (_previewModel3dAutoRotate() === enabled) return;
  _previewModel3dAutoRotate.set(enabled);
  persistPrefs();
}
