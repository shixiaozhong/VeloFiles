/** Metadata + in-process mesh handle returned to the native `nsh-gpu` 3D previewer. */
export interface MeshResource {
  /** Source format label (`"STL"`, `"OBJ"`, `"3MF"`, `"GLB"`, `"glTF"`). */
  format: string;
  /** Total triangle count in the source file. */
  triangleCount: number;
  /** Total vertex count in the source file. */
  vertexCount: number;
  /** Number of meshes / objects / build items. */
  objectCount: number;
  /** Original bounding-box X dimension (in file units, typically mm for STL/3MF). */
  sizeX: number;
  /** Original bounding-box Y dimension. */
  sizeY: number;
  /** Original bounding-box Z dimension. */
  sizeZ: number;
  /** Normalized Y-up vertical height (used by camera to center the model). */
  heightYup: number;
  /** Maximum half-extent used to dequantize `i16` normalized positions in the vertex shader. */
  quantScale: number;
  /** Unit label (`"mm"`, `"m"`, `"units"`). */
  unit: string;
  /** Optional generator/slicer application metadata (e.g. `"OrcaSlicer"` from 3MF). */
  generator: string;
  /** Optional `file:///` URL of an embedded thumbnail (e.g. from `.3mf`). */
  thumbnailUrl: string;
  /** Whether triangle count exceeded simplification threshold. */
  decimated: boolean;
  /** Number of triangles actually packed into the cached GPU mesh. */
  renderedTriangles: number;
  /** Bounding sphere radius of the centered, Y-up normalized mesh (for camera framing). */
  radius: number;
  /** In-process handle pointing to the packed vertex buffer in Rust's GPU mesh cache. */
  meshId: number;
}
