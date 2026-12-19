// Official VeloFiles plugin: copy selected paths in developer-friendly formats.
function toPosix(p) {
  return String(p || "").replace(/\\/g, "/");
}

exports.actions = {
  "copy-posix": async function (ctx, velo) {
    const paths = (ctx.paths || []).map(toPosix);
    if (paths.length === 0) return;
    const style = String(velo.settings.get("quoteStyle") ?? "none");
    const formatted = paths.map((p) => {
      if (style === "double") return `"${p}"`;
      if (style === "single") return `'${p}'`;
      return p;
    });
    await velo.clipboard.writeText(formatted.join("\n"));
    const isZh = String(ctx.locale || "").toLowerCase().startsWith("zh");
    return {
      message: isZh
        ? `已复制 ${paths.length} 条 POSIX 路径。`
        : `Copied ${paths.length} POSIX path(s).`,
    };
  },

  "copy-json-array": async function (ctx, velo) {
    const paths = (ctx.paths || []).map(toPosix);
    if (paths.length === 0) return;
    await velo.clipboard.writeText(JSON.stringify(paths, null, 2));
    const isZh = String(ctx.locale || "").toLowerCase().startsWith("zh");
    return {
      message: isZh
        ? `已复制 ${paths.length} 条路径的 JSON 数组。`
        : `Copied JSON array of ${paths.length} path(s).`,
    };
  },

  "copy-markdown-list": async function (ctx, velo) {
    const entries = Array.isArray(ctx.entries) ? ctx.entries : [];
    if (entries.length === 0) return;
    const lines = entries.map((e) => `- \`${e.name}\` (${toPosix(e.path)})`);
    await velo.clipboard.writeText(lines.join("\n"));
    const isZh = String(ctx.locale || "").toLowerCase().startsWith("zh");
    return {
      message: isZh
        ? `已复制 ${entries.length} 项的 Markdown 清单。`
        : `Copied Markdown list for ${entries.length} item(s).`,
    };
  },
};
