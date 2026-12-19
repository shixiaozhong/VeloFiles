// Official VeloFiles Ambient Wallpaper & Opacity plugin actions.
// Allows right-clicking any image or folder to apply it immediately as the window wallpaper.

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "bmp", "gif", "avif"]);

exports.actions = {
  "set-as-wallpaper": async function (ctx) {
    const entry = ctx.entries && ctx.entries[0];
    if (!entry || entry.isDir) {
      return {
        message: ctx.locale && ctx.locale.startsWith("zh")
          ? "请选择一张图片文件"
          : "Please select an image file.",
      };
    }
    return {
      ambientWallpaper: {
        action: "setImage",
        path: entry.path,
      },
      message: ctx.locale && ctx.locale.startsWith("zh")
        ? `已将“${entry.name}”设为窗口壁纸`
        : `Set “${entry.name}” as window wallpaper`,
    };
  },

  "use-folder-random": async function (ctx, velo) {
    const entry = ctx.entries && ctx.entries[0];
    if (!entry || !entry.isDir) {
      return {
        message: ctx.locale && ctx.locale.startsWith("zh")
          ? "请选择一个包含图片的文件夹"
          : "Please select a folder containing images.",
      };
    }
    const items = await velo.fs.listDir(entry.path);
    const count = Array.isArray(items)
      ? items.filter((it) => !it.isDir && IMAGE_EXTS.has(String(it.extension || "").toLowerCase())).length
      : 0;
    if (count === 0) {
      return {
        message: ctx.locale && ctx.locale.startsWith("zh")
          ? `“${entry.name}”中没有找到支持的图片文件`
          : `No supported images found in “${entry.name}”.`,
      };
    }
    return {
      ambientWallpaper: {
        action: "setFolder",
        path: entry.path,
      },
      message: ctx.locale && ctx.locale.startsWith("zh")
        ? `已启用“${entry.name}”作为壁纸轮换目录（共 ${count} 张图片）`
        : `Enabled “${entry.name}” for wallpaper rotation (${count} images)`,
    };
  },
};
