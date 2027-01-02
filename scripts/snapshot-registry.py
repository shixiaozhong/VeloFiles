"""Choose an optional immutable build input for both explorer architectures."""
import argparse
import json
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen


def snapshot(source, offline, legacy):
    if source:
        return json.loads(source.read_text(encoding="utf-8-sig"))
    if not offline:
        config = json.loads(
            (Path(__file__).resolve().parents[1] / "plugin-registry.json").read_text(encoding="utf-8")
        )
        repos = [config["sourceRepository"]]
        if not legacy:
            repos.insert(0, config["repository"])
        for repo in repos:
            url = f"https://raw.githubusercontent.com/{repo}/{config['branch']}/plugins-registry.json"
            try:
                with urlopen(url, timeout=15) as response:
                    index = json.loads(response.read())
                if (isinstance(index, dict) and index.get("schemaVersion") == 1
                        and isinstance(index.get("plugins"), list) and index["plugins"]):
                    return index
                print(f"::warning::Empty or invalid registry from {repo}")
            except (URLError, TimeoutError, json.JSONDecodeError, OSError) as error:
                print(f"::warning::No registry from {repo}: {error}")
    print("Building the explorer with an empty plugin catalog")
    return {"schemaVersion": 1, "plugins": []}


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output", type=Path)
mode = parser.add_mutually_exclusive_group()
mode.add_argument("--source", type=Path)
mode.add_argument("--offline", action="store_true")
mode.add_argument("--legacy", action="store_true", help="Use only app URLs for the fallback release asset")
args = parser.parse_args()
index = snapshot(args.source, args.offline, args.legacy)
if index.get("schemaVersion") != 1 or not isinstance(index.get("plugins"), list):
    raise SystemExit("Invalid registry format")
args.output.parent.mkdir(parents=True, exist_ok=True)
args.output.write_text(json.dumps(index, ensure_ascii=False) + "\n", encoding="utf-8")
