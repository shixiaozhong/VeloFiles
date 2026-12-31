# Plugin manifest

Generated from manifest.schema.json. Optional fields end in ?.

| Capability | Required permissions | Optional permissions |
|---|---|---|
| selected-files-v1 | fs:read-selected | clipboard:read, clipboard:write |
| metadata-v1 |  | fs:read, fs:write, clipboard:write |
| rpc-v1 |  |  |
| transform-v1 | fs:read, fs:write |  |
| preview-v1 | fs:read |  |
| directory-query-v1 | fs:read |  |
| directory-plan-v1 | fs:read, fs:write | clipboard:read, clipboard:write |
| workspace-tool-v1 | fs:read, tool:query |  |

## Types

```ts
export const EXTENSION_API = "1.0" as const;
export type PluginPermission = "fs:read" | "fs:read-selected" | "fs:write" | "fs:delete" | "tool:query" | "clipboard:read" | "clipboard:write";
export type PluginCapability = "selected-files-v1" | "metadata-v1" | "rpc-v1" | "transform-v1" | "preview-v1" | "directory-query-v1" | "directory-plan-v1" | "workspace-tool-v1";
export type PluginSandbox = "capabilities-v1" | "selected-files-v1" | "metadata-v1" | "rpc-v1" | "transform-v1" | "preview-v1" | "directory-query-v1" | "directory-plan-v1" | "workspace-tool-v1";
export type PluginRuntime = "sidecar" | "nsh-extension";
export type PluginCategory = "preview" | "files" | "media" | "developer" | "automation";
export type PluginActionSelection = "single" | "multiple" | "any";
export type PluginActionContext = "file" | "dir" | "background";
export type ExtensionApi = "1.0";
export type PluginUI = {
  runtime: "nsh-extension";
  entry: "ui.nshpkg";
  api: ExtensionApi;
  build: number;
};
export type PluginPreviewerContribution = {
  id: string;
  extensions: Array<string>;
  priority?: number;
  thumbnail?: boolean;
  detailsImage?: boolean;
  resources?: Record<string, Array<string>>;
};
export type PluginActionContribution = {
  id: string;
  title: string;
  titleZh?: string;
  effect?: string;
  icon?: string;
  contexts?: Array<PluginActionContext>;
  selection?: PluginActionSelection;
  extensions?: Array<string>;
  readClipboard?: boolean;
  input?: "names" | "paths" | "children" | "tree";
  settingKeys?: Array<string>;
  listing?: {
    depth?: string;
    files?: string;
    hidden?: string;
    ignore?: string;
  };
  outputExtensions?: Array<string>;
  outputSuffixes?: Array<string>;
  outputFolder?: {
    key: string;
    value: string;
    name: string;
  };
  transport?: "metadata-v1" | "selected-files-v1" | "transform-v1";
};
export type PluginSettingOption = {
  value: string;
  label: string;
  labelZh?: string;
};
export type PluginSettingSchema = {
  key: string;
  type: "boolean" | "select" | "string" | "number";
  title: string;
  titleZh?: string;
  description?: string;
  descriptionZh?: string;
  default?: string | boolean | number;
  options?: Array<PluginSettingOption>;
};
export type PluginMigration = {
  replaces?: Array<{
    from: string;
    legacyFlag?: string;
  }>;
  preferences?: Record<string, string>;
  storage?: Array<{
    key: string;
    source: string;
  }>;
};
export type WorkspaceTool = {
  program: string;
  marker: string;
  probe: Array<string>;
  versionPrefix: string;
  args: Array<string>;
  env: Record<string, string>;
  pointer?: string;
  backlink?: string;
  index: Array<string>;
  head: string;
  reference?: string;
  shared?: string;
};
export type PluginContributions = {
  rpc?: Array<string>;
  privateSettings?: Record<string, "string" | "number" | "boolean">;
  virtualFolders?: Array<{
    scheme: string;
    protocol: string;
  }>;
  previewers?: Array<PluginPreviewerContribution>;
  actions?: Array<PluginActionContribution>;
  settings?: Array<PluginSettingSchema>;
  tool?: WorkspaceTool;
};
export type SignedManifest = {
  schemaVersion?: number;
  id: string;
  name: string;
  nameZh?: string;
  version: string;
  beta?: boolean;
  author?: string;
  description?: string;
  descriptionZh?: string;
  icon?: string;
  category?: PluginCategory;
  tags?: Array<string>;
  official?: boolean;
  extensionApi?: ExtensionApi;
  runtime: PluginRuntime;
  ui?: PluginUI;
  workerProtocol?: "framed-v1";
  sandbox?: PluginSandbox;
  capabilities?: Array<PluginCapability>;
  entry: string;
  permissions?: Array<PluginPermission>;
  contributes?: PluginContributions;
  migration?: PluginMigration;
};
```
