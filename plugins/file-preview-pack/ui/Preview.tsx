import { extension } from "./plugin";
import type { FileEntry } from "../../../sdk/types";
import type { FilePreviewResult } from "../../../sdk/preview";
import { t } from "./i18n";
import { Model3dViewer } from "./Model3dViewer";
import { View } from "nsh";

export function is3dModelEntry(entry: FileEntry): boolean {
  if (entry.isDir) return false;
  const ext = entry.extension.toLowerCase();
  return ext === "stl" || ext === "obj" || ext === "glb" || ext === "gltf" || ext === "3mf";
}

function fmtDim(v: number): string {
  if (v >= 100) return v.toFixed(1);
  if (v >= 10) return v.toFixed(2);
  return v.toFixed(3);
}

export function metadata(data?: FilePreviewResult | null) {
  const model = data?.model3d;
  if (!model) return [];
  return [
    { label: t("detailsPane.dimensions"), value: [model.sizeX, model.sizeY, model.sizeZ].map(fmtDim).join(" × ") + " " + model.unit },
    { label: t("detailsPane.geometry"), value: t("detailsPane.geometryValue", {
      tris: model.triangleCount.toLocaleString(), verts: model.vertexCount.toLocaleString(),
    }) },
  ];
}

export function CompactPreview(props: { data?: FilePreviewResult | null; pending: boolean }) {
  return (
    <View
      testID="details-3d-preview"
      style={extension.api.theme.panelStyle("card")}
      class="h-52 w-full overflow-hidden border bg-background"
    >
      <If
        when={props.data?.model3d}
        else={
          <View class="flex-1 items-center justify-center p-4">
            <extension.ui.Text variant="detail" class="text-muted-foreground">
              {props.pending
                ? t("detailsPane.preview3dLoading")
                : t("detailsPane.preview3dUnavailable")}
            </extension.ui.Text>
          </View>
        }
      >
        <Model3dViewer model={props.data!.model3d!} compact />
      </If>
    </View>
  );
}
