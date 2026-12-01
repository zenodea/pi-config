#!/bin/sh
# Sound in, words out: runs listen.cjs (the speech model) inside a locked box.
# The box has no network, no home folder and nothing it can write to. It sees only
# the system's programs and this folder (the model, and the speech toolkit in kit/),
# both read-only.
# The microphone stays outside; whoever calls this pipes the sound in:
#
#   pw-record --raw --rate 16000 --channels 1 --format f32 - | ./listen.sh
set -eu

here=$(dirname "$(readlink -f "$0")")
repo=$(dirname "$(dirname "$here")")
native="$here/kit/sherpa-onnx-linux-$(uname -m | sed 's/x86_64/x64/; s/aarch64/arm64/')"

fail() {
	echo "voice: $1" >&2
	exit 3
}
command -v bwrap >/dev/null || fail "bwrap (bubblewrap) is not installed"
[ -d "$native" ] || fail "kit/ has no speech toolkit for this kind of machine ($(uname -m))"
# Without Git LFS the big files are small text files that only point at the real ones.
for big in "$here/model/encoder.int8.onnx" "$native/libonnxruntime.so"; do
	[ "$(stat -c %s "$big" 2>/dev/null || echo 0)" -gt 1000000 ] ||
		fail "the model and toolkit are not fetched: run git lfs install --local && git lfs pull in $repo"
done

exec bwrap --unshare-all --die-with-parent --new-session --clearenv --setenv PATH /usr/bin \
	--ro-bind /usr /usr --symlink usr/lib /lib --symlink usr/lib /lib64 --proc /proc --dev /dev \
	--ro-bind "$here" /app/voice \
	node /app/voice/listen.cjs
