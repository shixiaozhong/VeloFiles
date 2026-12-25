// Native GPU (nsh-gpu / wgpu 30) interactive 3D model viewport for STL, OBJ, GLB, and glTF previews.
import {
  cleanup,
  colorScheme,
  computed,
  effect,
  gpuView,
  Image,
  linkedSignal,
  reduceMotion,
  signal,
  View,
} from "nsh";
import { colors, parseCssColorToRgba } from "shadcn-nsh/theme";
import type { Model3dPreview } from "file-preview";
import { t } from "../i18n";
import {
  previewModel3dAutoRotate,
  previewModel3dBackground,
  previewModel3dCamera,
  previewModel3dColor,
  previewModel3dGrid,
  previewModel3dProjection,
  previewModel3dWireframe,
  type PreviewModel3dCamera,
  type PreviewModel3dColor,
} from "../store";
import { Badge, Button, getModel3dViewportTheme, Text } from "../ui";

interface Model3dGpuProps {
  meshId: number;
  yaw: number;
  pitch: number;
  dist: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  wireframe: boolean;
  grid: boolean;
  dark: boolean;
  themeRgb: number;
  ortho: boolean;
  color: PreviewModel3dColor;
}

const Model3dGpuCanvas = gpuView<Model3dGpuProps>("file-preview/model3d", {
  props: [
    "meshId",
    "yaw",
    "pitch",
    "dist",
    "targetX",
    "targetY",
    "targetZ",
    "wireframe",
    "grid",
    "dark",
    "themeRgb",
    "ortho",
    "color",
  ],
});

interface CameraState {
  yaw: number;
  pitch: number;
  dist: number;
  targetX: number;
  targetY: number;
  targetZ: number;
}

type CameraPreset = PreviewModel3dCamera;

function cameraForPreset(radius: number, heightYup: number, preset: CameraPreset): CameraState {
  const safeRadius = Math.max(radius || 50, 0.01);
  const dist = safeRadius * 2.95;
  const targetY = Math.max(heightYup || 0, 0) * 0.5;
  switch (preset) {
    case "front":
      return { yaw: 0, pitch: 0.06, dist, targetX: 0, targetY, targetZ: 0 };
    case "top":
      return { yaw: 0, pitch: 1.48, dist, targetX: 0, targetY, targetZ: 0 };
    case "right":
      return { yaw: Math.PI * 0.5, pitch: 0.06, dist, targetX: 0, targetY, targetZ: 0 };
    default:
      return { yaw: 0.68, pitch: 0.4, dist, targetX: 0, targetY, targetZ: 0 };
  }
}

function fmtDim(v: number): string {
  if (v >= 100) return v.toFixed(1);
  if (v >= 10) return v.toFixed(2);
  return v.toFixed(3);
}

export function Model3dViewer(props: { model: Model3dPreview; compact?: boolean }) {
  const wireframe = linkedSignal(() => previewModel3dWireframe());
  const showGrid = linkedSignal(() => previewModel3dGrid());
  const autoRotate = linkedSignal(() => previewModel3dAutoRotate());
  const ortho = linkedSignal(() => previewModel3dProjection() === "orthographic");
  const showThumb = signal(false);
  const dragging = signal(false);

  const isDark = () => {
    const bg = previewModel3dBackground();
    if (bg === "light") return false;
    if (bg === "dark") return true;
    return colorScheme() === "dark";
  };
  // The GPU surface is opaque. Match its clear color to the surrounding card,
  // leaving explicit light/dark studio backgrounds independent of the UI.
  const viewportTheme = computed(() => {
    if (previewModel3dBackground() !== "theme") {
      return { cssBg: getModel3dViewportTheme(isDark()).cssBg, themeRgb: -1 };
    }
    const cssBg = colors.card;
    const [r, g, b] = parseCssColorToRgba(cssBg);
    const byte = (c: number) => Math.max(0, Math.min(255, Math.round(c * 255)));
    return { cssBg, themeRgb: (byte(r) << 16) | (byte(g) << 8) | byte(b) };
  });
  const safeRadius = () => Math.max(props.model.radius || 50, 0.01);

  // Automatically re-frames to the configured default camera angle whenever the model or preset changes.
  const camera = linkedSignal<CameraState>(() =>
    cameraForPreset(props.model.radius, props.model.heightYup, previewModel3dCamera()),
  );

  let rafId: number | undefined;
  let lastRotateMs = 0;
  const stopAutoRotateRaf = () => {
    if (rafId !== undefined) {
      cancelAnimationFrame(rafId);
      rafId = undefined;
    }
  };
  cleanup(stopAutoRotateRaf);

  effect(() => {
    const running = autoRotate() && !showThumb() && !dragging() && !reduceMotion();
    stopAutoRotateRaf();
    if (!running) return;
    lastRotateMs = performance.now();
    const step = (now: number) => {
      rafId = undefined;
      if (!autoRotate() || showThumb() || dragging() || reduceMotion()) return;
      const dt = Math.min(0.1, Math.max(0, (now - lastRotateMs) / 1000));
      lastRotateMs = now;
      if (dt > 0) {
        camera.update((c) => ({ ...c, yaw: c.yaw + dt * 0.45 }));
      }
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
  });

  const setView = (preset: CameraPreset) => {
    camera.set(cameraForPreset(props.model.radius, props.model.heightYup, preset));
  };

  const zoomBy = (factor: number) => {
    const r = safeRadius();
    const minDist = r * 0.18;
    const maxDist = r * 14;
    camera.update((c) => ({
      ...c,
      dist: Math.max(minDist, Math.min(maxDist, c.dist * factor)),
    }));
  };

  const applyOrbit = (dx: number, dy: number) => {
    camera.update((c) => ({
      ...c,
      yaw: c.yaw - dx * 0.0085,
      pitch: Math.max(-1.52, Math.min(1.52, c.pitch + dy * 0.0085)),
    }));
  };

  const applyPan = (dx: number, dy: number) => {
    camera.update((c) => {
      const panScale = c.dist * 0.0014;
      const rightX = Math.cos(c.yaw);
      const rightZ = -Math.sin(c.yaw);
      return {
        ...c,
        targetX: c.targetX - rightX * dx * panScale,
        targetZ: c.targetZ - rightZ * dx * panScale,
        targetY: c.targetY + dy * panScale,
      };
    });
  };

  // Pointer drag state (left drag = orbit, Shift+left / right / middle drag = pan, double-click = reset)
  let primaryDragMode: "orbit" | "pan" | null = null;
  let lastPrimaryX = 0;
  let lastPrimaryY = 0;
  let movedDuringPrimaryPress = false;
  let lastTapAt = 0;
  let auxPanPos: { x: number; y: number } | null = null;

  return (
    <View testID="model3d-viewer" class="flex-1 min-h-0">
      {/* Top 3D Viewport Controls (hidden in compact Details pane mode) */}
      <If when={!props.compact}>
        <View class="h-9 flex-row items-center justify-between gap-2 border-b border-border bg-card px-3">
          <View class="flex-row items-center gap-1">
            <Button
              label={t("quickLook.modelIso")}
              variant="ghost"
              size="xs"
              onPress={() => setView("iso")}
            />
            <Button
              label={t("quickLook.modelFront")}
              variant="ghost"
              size="xs"
              onPress={() => setView("front")}
            />
            <Button
              label={t("quickLook.modelTop")}
              variant="ghost"
              size="xs"
              onPress={() => setView("top")}
            />
            <Button
              label={t("quickLook.modelRight")}
              variant="ghost"
              size="xs"
              onPress={() => setView("right")}
            />
            <Button
              label="+"
              variant="outline"
              size="xs"
              accessibilityLabel={t("quickLook.zoomIn")}
              onPress={() => zoomBy(0.8)}
            />
            <Button
              label="-"
              variant="outline"
              size="xs"
              accessibilityLabel={t("quickLook.zoomOut")}
              onPress={() => zoomBy(1.25)}
            />
          </View>

          <View class="flex-row items-center gap-1">
            <Button
              label={t("quickLook.ortho")}
              variant="outline"
              size="xs"
              selected={ortho()}
              onPress={() => ortho.update((v) => !v)}
            />
            <Button
              label={t("quickLook.wireframe")}
              variant="outline"
              size="xs"
              selected={wireframe()}
              onPress={() => wireframe.update((v) => !v)}
            />
            <Button
              label={t("quickLook.grid")}
              variant="outline"
              size="xs"
              selected={showGrid()}
              onPress={() => showGrid.update((v) => !v)}
            />
            <Button
              label={t("quickLook.autoRotate")}
              variant="outline"
              size="xs"
              selected={autoRotate()}
              onPress={() => autoRotate.update((v) => !v)}
            />
            <If when={props.model.thumbnailUrl.length > 0}>
              <Button
                label={showThumb() ? t("quickLook.view3d") : t("quickLook.thumbnail")}
                variant="outline"
                size="xs"
                selected={showThumb()}
                onPress={() => showThumb.update((v) => !v)}
              />
            </If>
          </View>
        </View>
      </If>

      {/* Main Native GPU 3D Viewport or Embedded Thumbnail */}
      <View
        style={{ backgroundColor: viewportTheme().cssBg }}
        class="flex-1 min-h-0"
      >
        <If
          when={!showThumb()}
          else={
            <View class="flex-1 items-center justify-center p-6 gap-3 bg-background">
              <Image
                src={props.model.thumbnailUrl}
                class="size-full object-contain"
              />
            </View>
          }
        >
          <Model3dGpuCanvas
            testID="model3d-gpu-canvas"
            meshId={props.model.meshId}
            yaw={camera().yaw}
            pitch={camera().pitch}
            dist={camera().dist}
            targetX={camera().targetX}
            targetY={camera().targetY}
            targetZ={camera().targetZ}
            wireframe={wireframe()}
            grid={showGrid()}
            dark={isDark()}
            themeRgb={viewportTheme().themeRgb}
            ortho={ortho()}
            color={previewModel3dColor()}
            onStartShouldSetResponder={() => true}
            onMoveShouldSetResponder={() => true}
            onResponderTerminationRequest={() => false}
            onResponderGrant={(e) => {
              primaryDragMode = e.modifiers.shift ? "pan" : "orbit";
              lastPrimaryX = e.pageX;
              lastPrimaryY = e.pageY;
              movedDuringPrimaryPress = false;
              dragging.set(true);
              return true;
            }}
            onResponderMove={(e) => {
              if (!primaryDragMode) return;
              const dx = e.pageX - lastPrimaryX;
              const dy = e.pageY - lastPrimaryY;
              if (dx === 0 && dy === 0) return;
              if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
                movedDuringPrimaryPress = true;
              }
              lastPrimaryX = e.pageX;
              lastPrimaryY = e.pageY;
              if (primaryDragMode === "orbit") {
                applyOrbit(dx, dy);
              } else {
                applyPan(dx, dy);
              }
            }}
            onResponderRelease={() => {
              if (!movedDuringPrimaryPress) {
                const now = Date.now();
                if (now - lastTapAt < 350) {
                  lastTapAt = 0;
                  setView(previewModel3dCamera());
                } else {
                  lastTapAt = now;
                }
              }
              primaryDragMode = null;
              dragging.set(false);
            }}
            onResponderTerminate={() => {
              primaryDragMode = null;
              dragging.set(false);
            }}
            onMouseMove={(e) => {
              if (e.pressedButton === "right" || e.pressedButton === "middle") {
                if (auxPanPos) {
                  const dx = e.pagePosition.x - auxPanPos.x;
                  const dy = e.pagePosition.y - auxPanPos.y;
                  if (dx !== 0 || dy !== 0) {
                    applyPan(dx, dy);
                  }
                }
                auxPanPos = { x: e.pagePosition.x, y: e.pagePosition.y };
              } else {
                auxPanPos = null;
              }
            }}
            onMouseUp={() => {
              auxPanPos = null;
            }}
            onMouseLeave={() => {
              auxPanPos = null;
            }}
            onContextMenu={() => {
              // Capture right-click on the 3D viewport so right-drag panning never opens a menu.
            }}
            onWheel={(e) => {
              const dy = e.deltaMode === "lines" ? e.delta.y * 32 : e.delta.y;
              if (dy !== 0) {
                zoomBy(Math.exp(dy * 0.0014));
              }
            }}
            class="flex-1"
          />
        </If>
      </View>

      {/* Bottom Geometry & Metadata Bar (hidden in compact Details pane mode) */}
      <If when={!props.compact}>
        <View
          testID="model3d-footer-bar"
          class="min-h-8 flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border bg-card px-3 py-1.5"
        >
          <View class="flex-row flex-wrap items-center gap-x-2 gap-y-1">
            <Text variant="detail" class="font-medium text-foreground tabular-nums">
              {fmtDim(props.model.sizeX)} × {fmtDim(props.model.sizeY)} ×{" "}
              {fmtDim(props.model.sizeZ)} {props.model.unit}
            </Text>
            <Text variant="detail" class="text-muted-foreground tabular-nums">
              • {t("quickLook.tris", { count: props.model.triangleCount.toLocaleString() })}
            </Text>
            <Text variant="detail" class="text-muted-foreground tabular-nums">
              • {t("quickLook.verts", { count: props.model.vertexCount.toLocaleString() })}
            </Text>
            <If when={props.model.objectCount > 1}>
              <Text variant="detail" class="text-muted-foreground tabular-nums">
                • {t("quickLook.objects", { count: props.model.objectCount })}
              </Text>
            </If>
            <If when={props.model.generator.length > 0}>
              <Badge label={props.model.generator} />
            </If>
            <If when={props.model.decimated}>
              <Badge
                label={t("quickLook.simplified", {
                  count: Math.round(props.model.renderedTriangles / 1000),
                })}
              />
            </If>
          </View>
          <Text variant="detail" class="shrink-0 text-muted-foreground">
            {t("quickLook.modelHints")}
          </Text>
        </View>
      </If>
    </View>
  );
}
