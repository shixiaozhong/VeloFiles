import type { PluginUI } from "./contracts";
import type { Features } from "./features";
import type { JSX } from "nsh";
import type { Platform } from "./platform";

export type Render = () => JSX.Element;
export interface SettingsPanel {
  render: Render;
  /** Omit to replace all schema rows. An empty list keeps all rows. */
  replaces?: string[];
}

export interface Command {
  id: string;
  label: () => string;
  run: () => void | Promise<void>;
  when?: () => boolean;
}

export interface PluginAPI extends Platform {
  contribute(features: Features): void;
}
export interface VeloFilesAPI {
  readonly version: PluginUI["api"];
  /** Register synchronously. Return the disposer from the default export. */
  register(id: string, setup: (api: PluginAPI) => void): () => void;
}
