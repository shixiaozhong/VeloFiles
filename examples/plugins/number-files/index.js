// Example VeloFiles JS Action Plugin: sequentially prefixes selected files/folders.
exports.actions = {
  "number-selected": async function (ctx, velo) {
    const sep = String(velo.settings.get("separator") || " - ");
    const padWidth = Math.max(2, String(ctx.entries.length).length);
    let renamed = 0;

    for (let i = 0; i < ctx.entries.length; i++) {
      const entry = ctx.entries[i];
      const prefix = String(i + 1).padStart(padWidth, "0") + sep;
      if (!entry.name.startsWith(prefix)) {
        await velo.fs.rename(entry.path, prefix + entry.name);
        renamed += 1;
      }
    }

    return {
      refresh: true,
      message:
        ctx.locale && ctx.locale.startsWith("zh")
          ? `已编号 ${renamed} 个项目`
          : `Numbered ${renamed} item(s)`,
    };
  },
};
