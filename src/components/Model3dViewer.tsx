import type { WebViewRef } from "nsh";
import { colorScheme, effect, Image, signal, View, WebView } from "nsh";
import type { Model3dPreview } from "file-preview";
import { t } from "../i18n";
import {
  Badge,
  Button,
  getModel3dViewportTheme,
  MODEL3D_VIEWPORT_DARK,
  MODEL3D_VIEWPORT_LIGHT,
  Text,
} from "../ui";

const CHUNK_SIZE = 1024 * 1024;

function buildViewerHtml(initialDark: boolean): string {
  const initialTheme = getModel3dViewportTheme(initialDark);
  const darkBg = MODEL3D_VIEWPORT_DARK.cssBg;
  const lightBg = MODEL3D_VIEWPORT_LIGHT.cssBg;
  const [darkR, darkG, darkB] = MODEL3D_VIEWPORT_DARK.clearRgb;
  const [lightR, lightG, lightB] = MODEL3D_VIEWPORT_LIGHT.clearRgb;

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; user-select: none; }
  html, body, #gl { width: 100%; height: 100%; overflow: hidden; display: block; }
  body { background: ${initialTheme.cssBg}; cursor: grab; }
  body.dragging { cursor: grabbing; }
</style>
</head>
<body>
<canvas id="gl"></canvas>
<script>
(() => {
  const canvas = document.getElementById("gl");
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: false, preserveDrawingBuffer: false });
  if (!gl) {
    document.body.innerHTML = '<div style="color:#aaa;font:13px sans-serif;padding:24px">WebGL2 unavailable</div>';
    return;
  }

  // ---- Minimal Mat4 math (column-major) ----
  function perspective(fovy, aspect, near, far) {
    const f = 1.0 / Math.tan(fovy * 0.5);
    const nf = 1.0 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ]);
  }
  function lookAt(eye, target, up) {
    let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
    let zl = Math.hypot(zx, zy, zz) || 1;
    zx /= zl; zy /= zl; zz /= zl;
    let xx = up[1] * zz - up[2] * zy;
    let xy = up[2] * zx - up[0] * zz;
    let xz = up[0] * zy - up[1] * zx;
    let xl = Math.hypot(xx, xy, xz) || 1;
    xx /= xl; xy /= xl; xz /= xl;
    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;
    return new Float32Array([
      xx, yx, zx, 0,
      xy, yy, zy, 0,
      xz, yz, zz, 0,
      -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
      -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
      -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
      1,
    ]);
  }
  function mulMat4(a, b) {
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        out[c * 4 + r] =
          a[r] * b[c * 4] +
          a[4 + r] * b[c * 4 + 1] +
          a[8 + r] * b[c * 4 + 2] +
          a[12 + r] * b[c * 4 + 3];
      }
    }
    return out;
  }

  function compileShader(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.error(gl.getShaderInfoLog(sh));
    }
    return sh;
  }
  function makeProgram(vs, fs) {
    const p = gl.createProgram();
    gl.attachShader(p, compileShader(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compileShader(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    return p;
  }

  // ---- Studio 3-point + hemisphere Blinn-Phong mesh shader (GPU screen-space normals!) ----
  const meshProg = makeProgram(
    \`#version 300 es
    layout(location=0) in vec3 a_pos;
    layout(location=1) in vec4 a_col;
    uniform mat4 u_mvp;
    uniform float u_scale;
    uniform float u_half_y;
    out vec3 v_pos;
    out vec3 v_col;
    void main() {
      vec3 world = a_pos * u_scale + vec3(0.0, u_half_y, 0.0);
      v_pos = world;
      v_col = a_col.rgb;
      gl_Position = u_mvp * vec4(world, 1.0);
    }\`,
    \`#version 300 es
    precision highp float;
    in vec3 v_pos;
    in vec3 v_col;
    uniform vec3 u_eye;
    uniform int u_wire;
    uniform int u_dark;
    out vec4 fragColor;
    void main() {
      if (u_wire == 1) {
        vec3 wc = u_dark == 1 ? vec3(0.70, 0.85, 1.0) : vec3(0.15, 0.35, 0.65);
        fragColor = vec4(wc, 1.0);
        return;
      }
      vec3 dx = dFdx(v_pos);
      vec3 dy = dFdy(v_pos);
      vec3 N = normalize(cross(dx, dy));
      if (!gl_FrontFacing) N = -N;
      vec3 V = normalize(u_eye - v_pos);

      vec3 L1 = normalize(vec3(0.60, 0.85, 0.75));
      vec3 L2 = normalize(vec3(-0.75, 0.45, -0.55));
      vec3 L3 = normalize(vec3(0.10, -0.75, 0.35));

      float diff1 = max(dot(N, L1), 0.0);
      float diff2 = max(dot(N, L2), 0.0);
      float diff3 = max(dot(N, L3), 0.0);

      vec3 H = normalize(L1 + V);
      float spec = pow(max(dot(N, H), 0.0), 40.0) * 0.20;

      float hemi = N.y * 0.5 + 0.5;
      vec3 amb = mix(vec3(0.24, 0.25, 0.28), vec3(0.42, 0.44, 0.48), hemi);
      vec3 lit = v_col * (amb + diff1 * 0.68 + diff2 * 0.26 + diff3 * 0.14) + vec3(spec);
      fragColor = vec4(clamp(lit, 0.0, 1.0), 1.0);
    }\`
  );

  // ---- Simple colored line shader for build plate grid & axes ----
  const lineProg = makeProgram(
    \`#version 300 es
    layout(location=0) in vec3 a_pos;
    layout(location=1) in vec3 a_col;
    uniform mat4 u_mvp;
    out vec3 v_col;
    void main() {
      v_col = a_col;
      gl_Position = u_mvp * vec4(a_pos, 1.0);
    }\`,
    \`#version 300 es
    precision highp float;
    in vec3 v_col;
    out vec4 fragColor;
    void main() {
      fragColor = vec4(v_col, 1.0);
    }\`
  );

  const meshLoc = {
    mvp: gl.getUniformLocation(meshProg, "u_mvp"),
    scale: gl.getUniformLocation(meshProg, "u_scale"),
    halfY: gl.getUniformLocation(meshProg, "u_half_y"),
    eye: gl.getUniformLocation(meshProg, "u_eye"),
    wire: gl.getUniformLocation(meshProg, "u_wire"),
    dark: gl.getUniformLocation(meshProg, "u_dark"),
  };
  const lineLoc = {
    mvp: gl.getUniformLocation(lineProg, "u_mvp"),
  };

  let meshVao = null, meshVbo = null, wireIbo = null;
  let meshVertCount = 0, wireIdxCount = 0;
  let gridVao = null, gridVbo = null, gridVertCount = 0;
  let pendingMeta = null;
  let pendingChunks = [];

  const state = {
    radius: 50,
    heightYup: 50,
    quantScale: 50,
    yaw: 0.68,
    pitch: 0.42,
    dist: 150,
    target: [0, 25, 0],
    wireframe: false,
    showGrid: true,
    dark: ${initialDark ? "true" : "false"},
  };

  function syncBodyBg() {
    document.body.style.background = state.dark ? ${JSON.stringify(darkBg)} : ${JSON.stringify(lightBg)};
  }

  function buildGrid(radius, dark) {
    const span = Math.max(radius * 2.2, 5);
    const rawStep = span / 12;
    const pow10 = Math.pow(10, Math.floor(Math.log10(Math.max(rawStep, 1e-4))));
    const norm = rawStep / pow10;
    const step = (norm < 2 ? 1 : norm < 5 ? 2 : 5) * pow10;
    const halfCount = Math.min(20, Math.max(6, Math.ceil(span / step)));
    const extent = halfCount * step;

    const minor = dark ? [0.24, 0.26, 0.29] : [0.84, 0.86, 0.89];
    const major = dark ? [0.33, 0.36, 0.40] : [0.74, 0.77, 0.82];
    const axisX = dark ? [0.75, 0.32, 0.32] : [0.82, 0.30, 0.30];
    const axisZ = dark ? [0.32, 0.56, 0.88] : [0.22, 0.48, 0.84];

    const data = [];
    const pushLine = (x1, y1, z1, x2, y2, z2, c) => {
      data.push(x1, y1, z1, c[0], c[1], c[2], x2, y2, z2, c[0], c[1], c[2]);
    };
    const y = -0.001 * radius;
    for (let i = -halfCount; i <= halfCount; i++) {
      const p = i * step;
      if (i === 0) {
        pushLine(-extent, y, 0, extent, y, 0, axisX);
        pushLine(0, y, -extent, 0, y, extent, axisZ);
      } else {
        const c = (i % 5 === 0) ? major : minor;
        pushLine(-extent, y, p, extent, y, p, c);
        pushLine(p, y, -extent, p, y, extent, c);
      }
    }

    const arr = new Float32Array(data);
    gridVertCount = arr.length / 6;
    if (!gridVao) {
      gridVao = gl.createVertexArray();
      gridVbo = gl.createBuffer();
    }
    gl.bindVertexArray(gridVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gridVbo);
    gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindVertexArray(null);
  }

  function decodeBase64ToBytes(b64) {
    const bin = atob(b64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function resetCamera(preset) {
    state.dist = state.radius * 2.95;
    state.target = [0, state.heightYup * 0.5, 0];
    if (preset === "front") {
      state.yaw = 0; state.pitch = 0.06;
    } else if (preset === "top") {
      state.yaw = 0; state.pitch = 1.48;
    } else if (preset === "right") {
      state.yaw = Math.PI * 0.5; state.pitch = 0.06;
    } else {
      state.yaw = 0.68; state.pitch = 0.40;
    }
    render();
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
  }

  function render() {
    resize();
    if (state.dark) {
      gl.clearColor(${darkR}, ${darkG}, ${darkB}, 1.0);
    } else {
      gl.clearColor(${lightR}, ${lightG}, ${lightB}, 1.0);
    }
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);

    const aspect = canvas.width / Math.max(1, canvas.height);
    const near = Math.max(state.radius * 0.005, 0.005);
    const far = Math.max(state.radius * 40, 2000);
    const proj = perspective(42 * Math.PI / 180, aspect, near, far);

    const cp = Math.cos(state.pitch);
    const eye = [
      state.target[0] + state.dist * cp * Math.sin(state.yaw),
      state.target[1] + state.dist * Math.sin(state.pitch),
      state.target[2] + state.dist * cp * Math.cos(state.yaw),
    ];
    const view = lookAt(eye, state.target, [0, 1, 0]);
    const mvp = mulMat4(proj, view);

    if (state.showGrid && gridVao && gridVertCount > 0) {
      gl.useProgram(lineProg);
      gl.uniformMatrix4fv(lineLoc.mvp, false, mvp);
      gl.bindVertexArray(gridVao);
      gl.drawArrays(gl.LINES, 0, gridVertCount);
    }

    if (meshVao && meshVertCount > 0) {
      gl.useProgram(meshProg);
      gl.uniformMatrix4fv(meshLoc.mvp, false, mvp);
      gl.uniform1f(meshLoc.scale, state.quantScale);
      gl.uniform1f(meshLoc.halfY, state.heightYup * 0.5);
      gl.uniform3fv(meshLoc.eye, new Float32Array(eye));
      gl.uniform1i(meshLoc.dark, state.dark ? 1 : 0);
      gl.bindVertexArray(meshVao);

      if (state.wireframe && wireIbo && wireIdxCount > 0) {
        gl.uniform1i(meshLoc.wire, 1);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIbo);
        gl.drawElements(gl.LINES, wireIdxCount, gl.UNSIGNED_INT, 0);
      } else {
        gl.uniform1i(meshLoc.wire, 0);
        gl.drawArrays(gl.TRIANGLES, 0, meshVertCount);
      }
    }
    gl.bindVertexArray(null);
  }

  function ensureWireframeIndices() {
    if (wireIdxCount > 0 || meshVertCount === 0) return;
    const triCount = Math.min(Math.floor(meshVertCount / 3), 120000);
    const edges = new Uint32Array(triCount * 6);
    for (let t = 0; t < triCount; t++) {
      const v = t * 3;
      const o = t * 6;
      edges[o] = v; edges[o + 1] = v + 1;
      edges[o + 2] = v + 1; edges[o + 3] = v + 2;
      edges[o + 4] = v + 2; edges[o + 5] = v;
    }
    wireIdxCount = edges.length;
    gl.bindVertexArray(meshVao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, edges, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
  }

  function uploadModel(meta, b64) {
    const bytes = decodeBase64ToBytes(b64);
    meshVertCount = Math.floor(bytes.byteLength / 12);
    wireIdxCount = 0;
    state.radius = Math.max(meta.radius || 50, 0.01);
    state.heightYup = Math.max(meta.heightYup || 0, 0);
    state.quantScale = Math.max(meta.quantScale || state.radius, 1e-4);
    state.dark = !!meta.dark;
    syncBodyBg();
    state.wireframe = !!meta.wireframe;
    state.showGrid = meta.grid !== false;

    if (!meshVao) {
      meshVao = gl.createVertexArray();
      meshVbo = gl.createBuffer();
      wireIbo = gl.createBuffer();
    }
    gl.bindVertexArray(meshVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, meshVbo);
    gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.STATIC_DRAW);
    // 12-byte vertex: [ix:i16, iy:i16, iz:i16, pad:i16, r:u8, g:u8, b:u8, a:u8]
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.SHORT, true, 12, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 12, 8);
    gl.bindVertexArray(null);

    if (state.wireframe) {
      ensureWireframeIndices();
    }

    buildGrid(state.radius, state.dark);
    resetCamera("iso");
  }

  // ---- Mouse & Wheel Controls ----
  let dragMode = null;
  let lastX = 0, lastY = 0;

  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  canvas.addEventListener("dblclick", () => resetCamera("iso"));
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    dragMode = (e.button === 2 || e.button === 1 || e.shiftKey) ? "pan" : "orbit";
    lastX = e.clientX;
    lastY = e.clientY;
    document.body.classList.add("dragging");
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!dragMode) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    if (dragMode === "orbit") {
      state.yaw -= dx * 0.0085;
      state.pitch = Math.max(-1.52, Math.min(1.52, state.pitch + dy * 0.0085));
    } else {
      const panScale = state.dist * 0.0014;
      const rightX = Math.cos(state.yaw);
      const rightZ = -Math.sin(state.yaw);
      state.target[0] -= rightX * dx * panScale;
      state.target[2] -= rightZ * dx * panScale;
      state.target[1] += dy * panScale;
    }
    render();
  });
  const endDrag = () => {
    dragMode = null;
    document.body.classList.remove("dragging");
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  window.addEventListener("wheel", (e) => {
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    const factor = Math.exp(dy * 0.0014);
    state.dist = Math.max(state.radius * 0.18, Math.min(state.radius * 14, state.dist * factor));
    render();
  }, { passive: false });
  window.addEventListener("resize", render);

  // ---- Bridge called from NSH TSX via injectJavaScript ----
  window.__viewer = {
    beginModel(meta) {
      pendingMeta = meta;
      pendingChunks = [];
    },
    appendChunk(chunk) {
      pendingChunks.push(chunk);
    },
    commitModel() {
      if (!pendingMeta) return;
      const meta = pendingMeta;
      const b64 = pendingChunks.join("");
      pendingMeta = null;
      pendingChunks = [];
      uploadModel(meta, b64);
    },
    setView(preset) {
      resetCamera(preset);
    },
    zoom(factor) {
      state.dist = Math.max(state.radius * 0.18, Math.min(state.radius * 14, state.dist * factor));
      render();
    },
    setOptions(opts) {
      if (typeof opts.wireframe === "boolean") {
        state.wireframe = opts.wireframe;
        if (state.wireframe) ensureWireframeIndices();
      }
      if (typeof opts.grid === "boolean") state.showGrid = opts.grid;
      if (typeof opts.dark === "boolean" && opts.dark !== state.dark) {
        state.dark = opts.dark;
        syncBodyBg();
        buildGrid(state.radius, state.dark);
      }
      render();
    },
  };

  syncBodyBg();
  buildGrid(50, state.dark);
  render();
})();
</script>
</body>
</html>`;
}

function fmtDim(v: number): string {
  if (v >= 100) return v.toFixed(1);
  if (v >= 10) return v.toFixed(2);
  return v.toFixed(3);
}

export function Model3dViewer(props: { model: Model3dPreview; compact?: boolean }) {
  let webViewRef: WebViewRef | undefined;
  const loaded = signal(false);
  const wireframe = signal(false);
  const showGrid = signal(true);
  const showThumb = signal(false);

  const isDark = () => colorScheme() === "dark";
  const initialHtml = buildViewerHtml(isDark());
  const hasWebView = () => WebView.available();

  const runScript = (script: string) => {
    if (!webViewRef || !loaded()) return;
    webViewRef.injectJavaScript(script);
  };

  const pushModel = () => {
    if (!webViewRef || !loaded()) return;
    const m = props.model;
    const meta = JSON.stringify({
      radius: m.radius,
      heightYup: m.heightYup,
      quantScale: m.quantScale,
      dark: isDark(),
      wireframe: wireframe(),
      grid: showGrid(),
    });
    webViewRef.injectJavaScript(`window.__viewer && window.__viewer.beginModel(${meta});`);
    const b64 = m.meshBase64;
    for (let offset = 0; offset < b64.length; offset += CHUNK_SIZE) {
      const slice = b64.slice(offset, offset + CHUNK_SIZE);
      webViewRef.injectJavaScript(
        `window.__viewer && window.__viewer.appendChunk(${JSON.stringify(slice)});`,
      );
    }
    webViewRef.injectJavaScript(`window.__viewer && window.__viewer.commitModel();`);
  };

  const setView = (preset: "iso" | "front" | "top" | "right") => {
    runScript(`window.__viewer && window.__viewer.setView(${JSON.stringify(preset)});`);
  };

  const zoomBy = (factor: number) => {
    runScript(`window.__viewer && window.__viewer.zoom(${factor});`);
  };

  effect(() => {
    props.model;
    loaded();
    if (loaded() && !showThumb()) {
      pushModel();
    }
  });

  effect(() => {
    const opts = JSON.stringify({
      wireframe: wireframe(),
      grid: showGrid(),
      dark: isDark(),
    });
    if (loaded() && webViewRef && !showThumb()) {
      runScript(`window.__viewer && window.__viewer.setOptions(${opts});`);
    }
  });

  return (
    <View testID="model3d-viewer" class="flex-1 min-h-0">
      {/* Top 3D Viewport Controls (hidden in compact Details pane mode) */}
      <If when={!props.compact}>
        <View class="h-9 flex-row items-center justify-between gap-2 border-b border-border bg-card px-3">
          <View class="flex-row items-center gap-1">
            <Button label={t("quickLook.modelIso")} variant="ghost" size="xs" onPress={() => setView("iso")} />
            <Button label={t("quickLook.modelFront")} variant="ghost" size="xs" onPress={() => setView("front")} />
            <Button label={t("quickLook.modelTop")} variant="ghost" size="xs" onPress={() => setView("top")} />
            <Button label={t("quickLook.modelRight")} variant="ghost" size="xs" onPress={() => setView("right")} />
            <Button label="+" variant="outline" size="xs" accessibilityLabel={t("quickLook.zoomIn")} onPress={() => zoomBy(0.8)} />
            <Button label="-" variant="outline" size="xs" accessibilityLabel={t("quickLook.zoomOut")} onPress={() => zoomBy(1.25)} />
          </View>

          <View class="flex-row items-center gap-1">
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

      {/* Main 3D Canvas or Embedded Thumbnail */}
      <View class="flex-1 min-h-0 bg-background">
        <If
          when={!showThumb() && hasWebView()}
          else={
            <View class="flex-1 items-center justify-center p-6 gap-3">
              <If
                when={props.model.thumbnailUrl.length > 0}
                else={
                  <Text class="text-xs text-muted-foreground">
                    {t("quickLook.webglUnavailable")}
                  </Text>
                }
              >
                <Image
                  src={props.model.thumbnailUrl}
                  class="size-full object-contain"
                />
              </If>
            </View>
          }
        >
          <WebView
            ref={(r) => (webViewRef = r)}
            html={initialHtml}
            zoomable={false}
            incognito
            onLoad={() => {
              loaded.set(true);
            }}
            class="flex-1"
          />
        </If>
      </View>

      {/* Bottom Geometry & Metadata Bar (hidden in compact Details pane mode) */}
      <If when={!props.compact}>
        <View class="h-8 flex-row items-center justify-between gap-2 border-t border-border bg-card px-3">
          <View class="flex-row items-center gap-2 overflow-hidden">
            <Text class="text-xs font-medium text-foreground tabular-nums">
              {fmtDim(props.model.sizeX)} × {fmtDim(props.model.sizeY)} ×{" "}
              {fmtDim(props.model.sizeZ)} {props.model.unit}
            </Text>
            <Text class="text-xs text-muted-foreground tabular-nums">
              • {t("quickLook.tris", { count: props.model.triangleCount.toLocaleString() })}
            </Text>
            <Text class="text-xs text-muted-foreground tabular-nums">
              • {t("quickLook.verts", { count: props.model.vertexCount.toLocaleString() })}
            </Text>
            <If when={props.model.objectCount > 1}>
              <Text class="text-xs text-muted-foreground tabular-nums">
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
          <Text class="shrink-0 text-xs text-muted-foreground">
            {t("quickLook.modelHints")}
          </Text>
        </View>
      </If>
    </View>
  );
}
