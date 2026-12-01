#!/bin/sh
# Sound in, words out: runs listen.cjs (the speech model) inside a locked box.
# The box has no network, no home folder and nothing it can write to. It sees only
# the system's programs, this folder and the speech toolkit, all read-only.
# The microphone stays outside; whoever calls this pipes the sound in:
#
#   pw-record --raw --rate 16000 --channels 1 --format f32 - | ./listen.sh
set -eu

here=$(dirname "$(readlink -f "$0")")
repo=$(dirname "$(dirname "$here")")
kit="$repo/node_modules/sherpa-onnx-node"
native="$repo/node_modules/sherpa-onnx-linux-$(uname -m | sed 's/x86_64/x64/; s/aarch64/arm64/')"

fail() {
	echo "voice: $1" >&2
	exit 3
}
command -v bwrap >/dev/null || fail "bwrap (bubblewrap) is not installed"
[ -d "$kit" ] && [ -d "$native" ] || fail "the speech toolkit is missing: run npm install in $repo"
# Without Git LFS the model is a small text file that only points at the real one.
[ "$(stat -c %s "$here/model/encoder.int8.onnx" 2>/dev/null || echo 0)" -gt 1000000 ] ||
	fail "the speech model is missing: run git lfs install --local && git lfs pull in $repo"

exec bwrap --unshare-all --die-with-parent --new-session --clearenv --setenv PATH /usr/bin \
	--ro-bind /usr /usr --symlink usr/lib /lib --symlink usr/lib /lib64 --proc /proc --dev /dev \
	--ro-bind "$here" /app/voice \
	--ro-bind "$kit" /app/node_modules/sherpa-onnx-node \
	--ro-bind "$native" "/app/node_modules/$(basename "$native")" \
	node /app/voice/listen.cjs
