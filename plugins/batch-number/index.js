// Official VeloFiles plugin: sequentially prefix selected files or folders.
exports.actions = {
  "number-selected": async function (ctx, velo) {
    const entries = Array.isArray(ctx.entries) ? ctx.entries : [];
    if (entries.length === 0) return;

    const sep = String(velo.settings.get("separator") ?? " - ");
    const rawStart = Number(velo.settings.get("startIndex"));
    const startIndex = Number.isFinite(rawStart) ? Math.max(0, Math.floor(rawStart)) : 1;
    const width = Math.max(2, String(startIndex + entries.length - 1).length);

    const sorted = entries.slice().sort((a, b) => a.name.localeCompare(b.name));
    let renamed = 0;
    for (let i = 0; i < sorted.length; i++) {
      const item = sorted[i];
      const prefix = String(startIndex + i).padStart(width, "0") + sep;
      if (item.name.startsWith(prefix)) continue;
      await velo.fs.rename(item.path, prefix + item.name);
      renamed++;
    }

    const isZh = String(ctx.locale || "").toLowerCase().startsWith("zh");
    return {
      refresh: renamed > 0,
      message: isZh
        ? `已顺序编号 ${renamed} 个项目。`
        : `Numbered ${renamed} item(s).`,
    };
  },
};
