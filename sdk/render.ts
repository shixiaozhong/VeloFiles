export type { MeshResource } from "./mesh";
import { gpuView } from "nsh";

/** The handle refers to a mesh uploaded by a preview worker, never a GPU pointer. */
export interface MeshViewProps {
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
  color: "blue" | "clay" | "amber" | "teal" | "silver";
}

export const MeshView = gpuView<MeshViewProps>("velofiles/mesh-v1", {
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
