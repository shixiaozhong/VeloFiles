import "./fixtures/plugins";
import { expect, open, test } from "nsh/test";
import { FileSystem } from "explorer-fs";
import { PluginHost } from "plugin-host";
import { installPluginFromArchive, refreshInstalledPlugins } from "../src/store";
import { APP_ENTRY, approvePluginReview, deletePluginFixture, DESKTOP, enterFolder } from "./testHelpers";

test("renders STL 3D models via optional official plugin + native nsh-gpu viewport with interactive camera presets, wheel zoom, and toggles", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(`${curDir}\\.nsh`, `model3d-gpu-e2e-${Date.now()}`);
  const pluginsDir = FileSystem.createDir(root, "_plugins");
  PluginHost.setPluginsDirOverride(pluginsDir);
  await refreshInstalledPlugins();
  try {
    const stlPath = FileSystem.createFile(root, "pyramid.stl");
    FileSystem.writeTextFile(
      stlPath,
      [
        "solid pyramid",
        "facet normal 0 0 1",
        "outer loop",
        "vertex 0 0 0",
        "vertex 20 0 0",
        "vertex 10 20 15",
        "endloop",
        "endfacet",
        "facet normal 0 1 0",
        "outer loop",
        "vertex 0 0 0",
        "vertex 10 20 15",
        "vertex 0 20 0",
        "endloop",
        "endfacet",
        "endsolid pyramid",
      ].join("\n"),
    );

    // Also create a real `.3mf` archive with a 3D mesh beside `pyramid.stl`
    const stage3mf = FileSystem.createDir(root, "_stage_3mf_mesh");
    const dir3d = FileSystem.createDir(stage3mf, "3D");
    FileSystem.writeTextFile(
      FileSystem.createFile(dir3d, "3dmodel.model"),
      `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter">
  <metadata name="Application">BambuStudio-Test</metadata>
  <resources>
    <object id="1" type="model">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0"/>
          <vertex x="30" y="0" z="0"/>
          <vertex x="0" y="30" z="0"/>
          <vertex x="0" y="0" z="25"/>
        </vertices>
        <triangles>
          <triangle v1="0" v2="1" v3="2"/>
          <triangle v1="0" v2="1" v3="3"/>
          <triangle v1="1" v2="2" v3="3"/>
          <triangle v1="2" v2="0" v3="3"/>
        </triangles>
      </mesh>
    </object>
  </resources>
  <build><item objectid="1"/></build>
</model>`,
    );
    const tmpZip = await FileSystem.compressEntries([dir3d], root, "zip", "prism_tmp");
    FileSystem.renameEntry(tmpZip, "prism.3mf");
    FileSystem.deleteEntries([stage3mf]);

    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      storage: {
        "explorer.prefs.v1": JSON.stringify({ previewDetailsPane3d: true }),
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:pyramid.stl");

    // 1. Before installing the 3D plugin, selecting pyramid.stl shows clean summary + install CTA (no 3D viewport)
    await app.press("label:pyramid.stl");
    await app.press("label:Show details pane");
    await app.waitFor("id:details-open-plugins-btn");
    expect(app.shows("id:details-3d-preview")).toBe(false);

    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-modal");
    await app.waitFor("id:quick-look-plugin-recommendation");
    await app.waitFor("id:quick-look-install-plugin-btn");

    // 2. One-click install the official 3D Model Preview plugin right from Quick Look; both Quick Look and Details Pane upgrade live to native GPU 3D!
    await app.press("id:quick-look-install-plugin-btn");
    await approvePluginReview(app);
    await app.waitFor("id:quick-look-modal >> id:model3d-gpu-canvas");
    await app.waitFor("id:details-3d-preview >> id:model3d-gpu-canvas");
    expect(app.texts().some((txt) => txt.includes("20.00 × 20.00 × 15.00 mm"))).toBe(true);
    const canvasRect = app.layout("id:quick-look-modal >> id:model3d-gpu-canvas");
    expect(canvasRect).not.toBeNull();
    expect(canvasRect!.width).toBeGreaterThan(200);
    expect(canvasRect!.height).toBeGreaterThan(150);

    // 3. Test camera presets, zoom buttons, wireframe/grid toggles, orbit drag, and wheel zoom
    await app.press("label:Front");
    await app.press("label:Top");
    await app.press("label:Right");
    await app.press("label:Iso");
    await app.press("label:Zoom in");
    await app.press("label:Zoom out");

    expect(app.accessibility("label:Ortho")?.selected).toBe(false);
    await app.press("label:Ortho");
    expect(app.accessibility("label:Ortho")?.selected).toBe(true);

    expect(app.accessibility("label:Wireframe")?.selected).toBe(false);
    await app.press("label:Wireframe");
    expect(app.accessibility("label:Wireframe")?.selected).toBe(true);

    expect(app.accessibility("label:Grid")?.selected).toBe(true);
    await app.press("label:Grid");
    expect(app.accessibility("label:Grid")?.selected).toBe(false);

    expect(app.accessibility("label:Rotate")?.selected).toBe(false);
    await app.press("label:Rotate");
    expect(app.accessibility("label:Rotate")?.selected).toBe(true);
    await app.press("label:Rotate");
    expect(app.accessibility("label:Rotate")?.selected).toBe(false);

    await app.drag("id:quick-look-modal >> id:model3d-gpu-canvas", { x: 40, y: -20 });
    await app.wheel("id:quick-look-modal >> id:model3d-gpu-canvas", { x: 0, y: 120 });

    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });

    // 4. Select prism.3mf and verify the installed 3D plugin renders live GPU 3D preview while keeping Browse button
    await app.press("label:prism.3mf");
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-modal >> id:model3d-gpu-canvas");
    await app.waitFor("id:quick-look-browse-3mf-btn");
    expect(app.texts().some((txt) => txt.includes("30.00 × 30.00 × 25.00 mm"))).toBe(true);
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
  } finally {
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    await deletePluginFixture(root);
  }
});

test("3D model preview plugin applies persisted File Preview 3D defaults on open", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(`${curDir}\\.nsh`, `model3d-prefs-e2e-${Date.now()}`);
  const pluginsDir = FileSystem.createDir(root, "_plugins");
  PluginHost.setPluginsDirOverride(pluginsDir);
  await refreshInstalledPlugins();
  try {
    const localAsset = PluginHost.findLocalPluginAsset(
      `official.file-preview-pack-${PluginHost.platformArchKey()}.vfplugin`,
    );
    expect(localAsset).not.toBeNull();
    await installPluginFromArchive(localAsset!, null);

    const stlPath = FileSystem.createFile(root, "wedge.stl");
    FileSystem.writeTextFile(
      stlPath,
      [
        "solid wedge",
        "facet normal 0 0 1",
        "outer loop",
        "vertex 0 0 0",
        "vertex 10 0 0",
        "vertex 5 10 8",
        "endloop",
        "endfacet",
        "endsolid wedge",
      ].join("\n"),
    );

    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      storage: {
        "explorer.prefs.v1": JSON.stringify({
          previewModel3dCamera: "top",
          previewModel3dProjection: "orthographic",
          previewModel3dBackground: "dark",
          previewModel3dColor: "clay",
          previewModel3dDetail: "original",
          previewModel3dGrid: false,
          previewModel3dWireframe: true,
          previewModel3dAutoRotate: true,
        }),
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:wedge.stl");

    await app.press("label:wedge.stl");
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-modal");
    await app.waitFor("id:quick-look-modal >> id:model3d-gpu-canvas");

    const migrated = JSON.parse(app.storage()["explorer.plugins.v1"]).settings["official.file-preview-pack"];
    expect(migrated.detail).toBe("original");
    expect(migrated.previewModel3dCamera).toBe("top");
    expect(migrated.previewModel3dGrid).toBe(false);
    expect(app.accessibility("label:Ortho")?.selected).toBe(true);
    expect(app.accessibility("label:Wireframe")?.selected).toBe(true);
    expect(app.accessibility("label:Grid")?.selected).toBe(false);
    expect(app.accessibility("label:Rotate")?.selected).toBe(true);

    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
  } finally {
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    await deletePluginFixture(root);
  }
});
