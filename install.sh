#!/usr/bin/env bash
# Point pi's agent folder at this repo: every extension, the rules, the theme, the agent profiles,
# keybindings.json, shortcuts.json and models.json become links into here, so an edit here is
# live after /reload in pi. Safe to run again.
#
#   ./install.sh               # into ~/.pi/agent (or $PI_CODING_AGENT_DIR)
#   ./install.sh --uninstall   # remove the links again
set -euo pipefail

repo="$(cd "$(dirname "$0")" && pwd)"
agent="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"

# link SRC DST: point DST at SRC; anything else already there moves to DST.bak.
link() {
  [[ "$(readlink "$2" 2>/dev/null || true)" == "$1" ]] && return 0
  if [[ -L "$2" ]]; then
    rm "$2"
  elif [[ -e "$2" ]]; then
    mv "$2" "$2.bak"
    echo "kept the old $(basename "$2") as $2.bak"
  fi
  ln -s "$1" "$2"
  echo "linked $2"
}

# Remove the links in DIR that point into this repo; with "dead", only those
# whose target is gone (an extension deleted from here).
unlink_ours() {
  local item
  for item in "$1"/*; do
    [[ -L "$item" && "$(readlink "$item")" == "$repo"/* ]] || continue
    [[ "${2:-}" == dead && -e "$item" ]] && continue
    rm "$item"
    echo "unlinked $item"
  done
}

if [[ "${1:-}" == "--uninstall" ]]; then
  for dir in "$agent" "$agent/extensions" "$agent/themes" "$agent/agents"; do
    [[ -d "$dir" ]] && unlink_ours "$dir"
  done
  exit 0
fi

mkdir -p "$agent/extensions" "$agent/themes" "$agent/agents"
link "$repo/rules" "$agent/rules"
link "$repo/keybindings.json" "$agent/keybindings.json"
link "$repo/models.json" "$agent/models.json"
link "$repo/shortcuts.json" "$agent/shortcuts.json"
for item in "$repo"/extensions/*; do
  link "$item" "$agent/extensions/$(basename "$item")"
done
for item in "$repo"/themes/*; do
  link "$item" "$agent/themes/$(basename "$item")"
done
for item in "$repo"/agents/*.md; do
  link "$item" "$agent/agents/$(basename "$item")"
done
unlink_ours "$agent/extensions" dead
unlink_ours "$agent/agents" dead

# settings.json is merged, not linked: pi writes its own keys into it
# (/settings, the last changelog seen). Match the dotfiles renderer: seed maps
# without dropping saved preferences; manage only the common display and tool defaults.
node -e '
const fs = require("fs");
const [target, source] = process.argv.slice(1);
let current = {};
try { current = JSON.parse(fs.readFileSync(target, "utf8")); } catch (error) { if (error.code !== "ENOENT") throw error; }
const defaults = JSON.parse(fs.readFileSync(source, "utf8"));
const merged = { ...defaults, ...current };
for (const key of ["modelThinkingLevels", "subagentTiers", "retry"]) merged[key] = { ...defaults[key], ...current[key] };
for (const key of ["theme", "quietStartup", "collapseChangelog", "defaultTools"]) merged[key] = defaults[key];
if (JSON.stringify(merged) !== JSON.stringify(current)) {
  fs.writeFileSync(target + ".tmp", JSON.stringify(merged, null, 2) + "\n");
  fs.renameSync(target + ".tmp", target);
  console.log("updated " + target);
}
' "$agent/settings.json" "$repo/settings.json"

# voice/ keeps its speech model and toolkit in this repo through Git LFS. Without them
# everything else still works; holding space then says what is missing.
voice() {
  if [[ "$(stat -c %s "$repo/extensions/voice/model/encoder.int8.onnx" 2>/dev/null || echo 0)" -lt 1000000 ]]; then
    git -C "$repo" lfs install --local >/dev/null
    git -C "$repo" lfs pull
  fi
}
voice || echo "voice is off: it needs git-lfs"

echo "done: run /reload in pi"
