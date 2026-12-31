import type {
  PreviewMarkdownMode,
  PreviewTextLimitKb,
  PreviewTableRows,
} from "./model";
import {
  _previewSpaceQuickLook,
  _previewMediaAutoPlay,
  _previewMediaMuted,
  _previewMediaLoop,
  _previewCodeWrap,
  _previewMarkdownMode,
  _previewTextMaxKb,
  _previewTableRows,
  _previewDetailsPaneText,
} from "./state";
import { persistPrefs } from "./persistence";

export const previewSpaceQuickLook = () => _previewSpaceQuickLook();
export const previewMediaAutoPlay = () => _previewMediaAutoPlay();
export const previewMediaMuted = () => _previewMediaMuted();
export const previewMediaLoop = () => _previewMediaLoop();
export const previewCodeWrap = () => _previewCodeWrap();
export const previewMarkdownMode = () => _previewMarkdownMode();
export const previewTextMaxKb = () => _previewTextMaxKb();
export const previewTableRows = () => _previewTableRows();
export const previewDetailsPaneText = () => _previewDetailsPaneText();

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

export function setPreviewTableRows(limit: PreviewTableRows) {
  if (_previewTableRows() === limit) return;
  _previewTableRows.set(limit);
  persistPrefs();
}

export function setPreviewDetailsPaneText(enabled: boolean) {
  if (_previewDetailsPaneText() === enabled) return;
  _previewDetailsPaneText.set(enabled);
  persistPrefs();
}
