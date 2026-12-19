// Official VeloFiles plugin: group selected files into clean subfolders by category or extension.
const CATEGORY_MAP = {
  Images: ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "tif", "tiff", "avif", "heic", "psd"],
  Documents: ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "rtf", "csv", "odt", "epub"],
  Archives: ["zip", "7z", "rar", "tar", "gz", "bz2", "xz", "zst", "iso"],
  Audio: ["mp3", "wav", "flac", "aac", "ogg", "m4a", "wma", "opus"],
  Video: ["mp4", "mkv", "mov", "avi", "webm", "wmv", "flv", "m4v"],
  Code: ["ts", "tsx", "js", "jsx", "rs", "py", "go", "java", "c", "cpp", "h", "hpp", "cs", "json", "toml", "yaml", "yml", "html", "css", "sh", "ps1", "sql"],
  Models3D: ["stl", "obj", "glb", "gltf", "fbx", "step", "stp", "3mf"],
};

const EXT_TO_BUCKET = {};
for (const bucket of Object.keys(CATEGORY_MAP)) {
  for (const ext of CATEGORY_MAP[bucket]) {
    EXT_TO_BUCKET[ext] = bucket;
  }
}

exports.actions = {
  "organize-selected": async function (ctx, velo) {
    const entries = (Array.isArray(ctx.entries) ? ctx.entries : []).filter((e) => !e.isDir);
    if (entries.length === 0) return;

    const mode = String(velo.settings.get("mode") ?? "category");
    const baseDir = String(ctx.currentDir || "");
    if (!baseDir) return;

    const groups = new Map();
    for (const item of entries) {
      const ext = String(item.extension || "").replace(/^\./, "").toLowerCase();
      let folderName;
      if (mode === "extension") {
        folderName = ext ? ext.toUpperCase() : "Other";
      } else {
        folderName = (ext && EXT_TO_BUCKET[ext]) || "Other";
      }
      if (!groups.has(folderName)) {
        groups.set(folderName, []);
      }
      groups.get(folderName).push(item.path);
    }

    let movedCount = 0;
    for (const [folderName, paths] of groups.entries()) {
      const destDir = await velo.fs.createDir(baseDir, folderName);
      await velo.fs.move(paths, destDir);
      movedCount += paths.length;
    }

    const isZh = String(ctx.locale || "").toLowerCase().startsWith("zh");
    return {
      refresh: movedCount > 0,
      message: isZh
        ? `已将 ${movedCount} 个文件归档至 ${groups.size} 个子文件夹。`
        : `Organized ${movedCount} file(s) into ${groups.size} subfolder(s).`,
    };
  },
};
