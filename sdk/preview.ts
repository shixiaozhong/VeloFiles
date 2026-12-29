import type { MeshResource } from "./mesh";
export type Model3dPreview = MeshResource;
export interface FilePreviewResult {
  /** Selected preview rendering mode. */
  mode: PreviewMode;
  /** Text content for `Markdown`, `Code`, `Text`, or `Hex` modes (empty otherwise). */
  content: string;
  /** Whether `content` was truncated to `max_bytes`. */
  truncated: boolean;
  /** Total file size in bytes (0 for directories). */
  totalBytes: number;
  /** Number of lines in `content` (0 for non-text modes). */
  lineCount: number;
  /** Language hint for `Code` / `Markdown` (e.g. `"rust"`, `"typescript"`, `"json"`), empty otherwise. */
  language: string;
  /** Local `file://` URL for `Image`, `Svg`, or `Pdf` (page 1) mode (empty otherwise). */
  fileUrl: string;
  /** Intrinsic SVG canvas width for `Svg` mode (0 otherwise). */
  svgWidth: number;
  /** Intrinsic SVG canvas height for `Svg` mode (0 otherwise). */
  svgHeight: number;
  /** Total page count for `Pdf` mode (0 otherwise). */
  pdfPageCount: number;
  /** Direct entry count for `Directory` mode (0 otherwise). */
  childCount: number;
  /** Parsed table data for `Table` mode (`null` otherwise). */
  table?: TablePreview | null;
  /** Optional section heading for `KeyValue` mode (empty otherwise). */
  kvTitle: string;
  /** Key-value property rows for `KeyValue` mode (`null` otherwise). */
  kvItems?: (KeyValueItem)[] | null;
  /** Parsed 3D geometry & metadata for `Model3d` mode (`null` otherwise). */
  model3d?: Model3dPreview | null;
}

/** Single key-value property entry for `PreviewMode::KeyValue`. */
export interface KeyValueItem {
  /** Property display label. */
  label: string;
  /** Property display value. */
  value: string;
}



/** Rendered PDF page payload returned by `FilePreview.renderPdfPage`. */
export interface PdfPageResult {
  /** Zero-based page index that was rendered. */
  pageIndex: number;
  /** Total number of pages in the PDF document. */
  pageCount: number;
  /** `file:///` URL pointing to the rendered PNG image of this page. */
  imageUrl: string;
  /** Rendered image width in pixels. */
  width: number;
  /** Rendered image height in pixels. */
  height: number;
}

/** High-level rendering mode for a previewed file system entry. */
export type PreviewMode = "image" | "svg" | "video" | "audio" | "pdf" | "model3d" | "markdown" | "code" | "text" | "table" | "keyValue" | "binary" | "directory";

/** Rendered SVG preview payload returned by `FilePreview.renderSvg`. */
export interface SvgRenderResult {
  /** `file:///` URL pointing to the cached rendered PNG image. */
  imageUrl: string;
  /** Intrinsic SVG canvas width (rounded to nearest integer, >= 1). */
  width: number;
  /** Intrinsic SVG canvas height (rounded to nearest integer, >= 1). */
  height: number;
}

/** Parsed tabular preview for `.csv` / `.tsv` files. */
export interface TablePreview {
  /** Column headers (first row). */
  headers: (string)[];
  /** Data rows (capped for fast rendering). */
  rows: ((string)[])[];
  /** Total number of data rows in the read buffer. */
  totalRows: number;
  /** Whether rows or columns were truncated. */
  truncated: boolean;
}

/** Lightweight text preview result (used by the inline Details pane). */
export interface TextPreview {
  /** Preview text content (empty when binary). */
  content: string;
  /** Whether the file was truncated to the requested byte limit. */
  truncated: boolean;
  /** Whether the file appears to contain binary data. */
  isBinary: boolean;
  /** Total file size in bytes. */
  totalBytes: number;
  /** Number of lines in `content` (0 when empty or binary). */
  lineCount: number;
}

/** Rich container summary for a `.3mf` 3D manufacturing archive. */
export interface ThreeMfSummary {
  /** Model title from `<metadata name="Title">` when present. */
  title: string;
  /** Designer name from `<metadata name="Designer">` when present. */
  designer: string;
  /** Authoring / slicer application from `.model` metadata or `slice_info.config`. */
  application: string;
  /** Cached `file:///` URL of the embedded thumbnail image when present. */
  thumbnailUrl: string;
  /** Number of `.model` entries inside the `.3mf` package. */
  modelCount: number;
  /** Number of `.gcode` entries inside the `.3mf` package. */
  gcodeCount: number;
  /** Number of raster image entries (`.png`, `.jpg`, `.jpeg`, `.webp`). */
  imageCount: number;
  /** Total number of archive entries. */
  totalEntries: number;
  /** Total uncompressed size across all file entries inside the `.3mf`. */
  totalUncompressedBytes: number;
  /** Whether the `.3mf` package contains a top-level `3D/` directory. */
  hasModelsDir: boolean;
  /** Whether the `.3mf` package contains a top-level `Metadata/` directory. */
  hasMetadataDir: boolean;
}
