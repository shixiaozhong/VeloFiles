"""Generate public TypeScript declarations and the field reference from the runtime schema."""
import json
from pathlib import Path

root = Path(__file__).resolve().parents[1]
schema = json.loads((root / "sdk/manifest.schema.json").read_text(encoding="utf8"))

def ts(spec, depth=0):
    if "$ref" in spec:
        return spec["$ref"].split("/")[-1]
    if "enum" in spec:
        return " | ".join(json.dumps(x) for x in spec["enum"])
    kind = spec["type"]
    if isinstance(kind, list):
        return " | ".join(kind)
    if kind == "object":
        if "properties" not in spec:
            return "Record<string, " + ts(spec["additionalProperties"]) + ">"
        required = spec.get("required", [])
        fields = []
        for name, child in spec["properties"].items():
            key = name if name in required else name + "?"
            fields.append("  " * (depth + 1) + key + ": " + ts(child, depth + 1) + ";")
        return "{\n" + "\n".join(fields) + "\n" + "  " * depth + "}"
    if kind == "array":
        return "Array<" + ts(spec["items"], depth) + ">"
    return "number" if kind == "integer" else kind

lines = ["// Generated from manifest.schema.json by scripts/generate-plugin-schema.py."]
api, = schema["$defs"]["ExtensionApi"]["enum"]
if api != json.loads((root / "nsh.json").read_text(encoding="utf8"))["extensions"]["api"]:
    raise ValueError("The NSH API and manifest schema must match")
lines.append(f"export const EXTENSION_API = {json.dumps(api)} as const;")
for name, spec in schema["$defs"].items():
    target = "SignedManifest" if name == "PluginManifest" else name
    lines.append(f"export type {target} = {ts(spec)};")
lines.append("export const PLUGIN_SANDBOXES = " + json.dumps(schema["$defs"]["PluginSandbox"]["enum"]) + " as const;")
(root / "sdk/contracts.ts").write_text("\n".join(lines) + "\n", encoding="utf8", newline="\n")
docs = ["# Plugin manifest", "", "Generated from manifest.schema.json. Optional fields end in ?.", "",
        "| Capability | Required permissions | Optional permissions |", "|---|---|---|"]
for key, spec in schema["x-access"].items():
    docs.append(f"| {key} | {', '.join(spec['required'])} | {', '.join(spec['optional'])} |")
docs.extend(["", "## Types", "", chr(96)*3+"ts", *lines[1:-1], chr(96)*3, ""])
(root / "sdk/MANIFEST.md").write_text("\n".join(docs), encoding="utf8", newline="\n")
