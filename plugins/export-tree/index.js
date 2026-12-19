// Official VeloFiles plugin: export ASCII or Markdown directory tree of a folder to clipboard.
const MAX_NODES = 1200;

function parseIgnoreSet(raw) {
  const set = new Set();
  for (const part of String(raw || "").split(",")) {
    const clean = part.trim().toLowerCase();
    if (clean) set.add(clean);
  }
  return set;
}

function compareEntries(a, b) {
  if (Boolean(a.isDir) !== Boolean(b.isDir)) {
    return a.isDir ? -1 : 1;
  }
  return String(a.name || "").localeCompare(String(b.name || ""), undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

async function collectTree(velo, rootPath, rootName, opts, mode) {
  const lines = [mode === "markdown" ? `- **${rootName}/**` : `${rootName}/`];
  let count = 0;
  let truncated = false;

  async function walk(dirPath, depth, prefix) {
    if (depth > opts.maxDepth || truncated) return;
    let items;
    try {
      items = await velo.fs.listDir(dirPath);
    } catch {
      return;
    }
    if (!Array.isArray(items)) return;

    const filtered = items
      .filter((item) => {
        const name = String(item.name || "");
        if (!name) return false;
        if (!opts.includeHidden && name.startsWith(".")) return false;
        if (opts.ignoreSet.has(name.toLowerCase())) return false;
        if (!opts.includeFiles && !item.isDir) return false;
        return true;
      })
      .sort(compareEntries);

    for (let i = 0; i < filtered.length; i++) {
      if (count >= MAX_NODES) {
        truncated = true;
        lines.push(mode === "markdown" ? `${"  ".repeat(depth)}- ...` : `${prefix}└── ...`);
        return;
      }
      const item = filtered[i];
      const isLast = i === filtered.length - 1;
      count += 1;

      if (mode === "markdown") {
        const indent = "  ".repeat(depth);
        lines.push(item.isDir ? `${indent}- **${item.name}/**` : `${indent}- ${item.name}`);
        if (item.isDir && depth < opts.maxDepth) {
          await walk(item.path, depth + 1, "");
        }
      } else {
        const branch = isLast ? "└── " : "├── ";
        lines.push(`${prefix}${branch}${item.name}${item.isDir ? "/" : ""}`);
        if (item.isDir && depth < opts.maxDepth) {
          await walk(item.path, depth + 1, `${prefix}${isLast ? "    " : "│   "}`);
        }
      }
    }
  }

  await walk(rootPath, 1, "");
  return { text: lines.join("\n"), count, truncated };
}

async function runExport(ctx, velo, mode) {
  const entry = (Array.isArray(ctx.entries) ? ctx.entries : []).find((e) => e.isDir);
  if (!entry || !entry.path) return;

  const maxDepth = Math.max(1, Math.min(8, Number(velo.settings.get("maxDepth") ?? 4) || 4));
  const ignoreSet = parseIgnoreSet(
    velo.settings.get("ignorePatterns") ?? "node_modules,.git,target,dist,.nsh,__pycache__,.venv",
  );
  const includeFiles = velo.settings.get("includeFiles") !== false;
  const includeHidden = Boolean(velo.settings.get("includeHidden"));

  const rootName =
    entry.name || entry.path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || entry.path;

  const result = await collectTree(
    velo,
    entry.path,
    rootName,
    { maxDepth, ignoreSet, includeFiles, includeHidden },
    mode,
  );
  velo.clipboard.writeText(result.text);

  const isZh = String(ctx.locale || "").toLowerCase().startsWith("zh");
  const fmtLabel = mode === "markdown" ? "Markdown" : "ASCII";
  const suffix = result.truncated ? (isZh ? "（已达上限截断）" : " (truncated)") : "";
  return {
    message: isZh
      ? `已复制 ${fmtLabel} 目录树（${result.count} 项）${suffix}`
      : `Copied ${fmtLabel} directory tree (${result.count} item(s))${suffix}.`,
  };
}

exports.actions = {
  "copy-ascii-tree": async function (ctx, velo) {
    return runExport(ctx, velo, "ascii");
  },
  "copy-markdown-tree": async function (ctx, velo) {
    return runExport(ctx, velo, "markdown");
  },
};
