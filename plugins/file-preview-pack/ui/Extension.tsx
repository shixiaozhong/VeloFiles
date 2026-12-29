import { extension } from "./plugin";
import {
  restorePreferences,
  previewModel3dDetail,
  previewDetailsPane3d,
  model3dMaxTrisForDetail,
} from "./preferences";
import { is3dModelEntry, CompactPreview, metadata } from "./Preview";
import { Model3dViewer } from "./Model3dViewer";
import { createPanel } from "./Settings";

export default extension.activate((plugin) => {
  plugin.ui.registerSettings(createPanel(), ["detail"]);
  plugin.contribute({
    start: restorePreferences,
    preview: {
      matches: is3dModelEntry,
      detailsEnabled: previewDetailsPane3d,
      revision: previewModel3dDetail,
      options: () => ({ maxBytes: undefined, maxTris: model3dMaxTrisForDetail(previewModel3dDetail()) }),
      render: (props) => <Model3dViewer model={props.data.model3d!} />,
      supports: (data) => data?.mode === "model3d" && !!data.model3d,
      compact: (props) => <CompactPreview data={props.data} pending={props.pending} />,
      metadata,
    },
  });
});
