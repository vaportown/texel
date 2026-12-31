#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Stage a candidate from the validated Linux build in a fresh checkout.
set -euo pipefail
fail() { echo "$1" >&2; exit 1; }
cd "$(dirname "$0")/.."
version=$(node -p 'require("./package.json").version')
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'Expected a three-part version.'
[[ $(uname -sm) == 'Linux x86_64' ]] || fail 'This build requires Linux on x86_64.'
grep -Fxq "project(Texel VERSION $version LANGUAGES C CXX)" plugin/CMakeLists.txt
bundle="$PWD/build/vst3/VST3/Release/Texel.vst3"
[[ -f "$bundle/Contents/x86_64-linux/Texel.so" && -z $(find "$bundle" -type l -print -quit) ]] || fail 'Expected an x86_64 plug-in bundle without symlinks.'
mkdir -p dist
out="$PWD/dist/release"
mkdir "$out"
node tools/standalone.mjs
cp dist/Texel.html "$out"
npm pack --ignore-scripts --pack-destination "$out"
node tools/test-package.mjs "$out/vaportown-texel-$version.tgz"
node tools/presets.mjs build/Presets
(cd build && zip -q -X "$out/Texel-$version-presets.zip" Presets/*.vstpreset)
(cd "$(dirname "$bundle")" && zip -qr -X "$out/Texel-$version-linux-x86_64-vst3.zip" Texel.vst3)
unzip -q "$out/Texel-$version-linux-x86_64-vst3.zip" -d build/unpacked
diff -qr "$bundle" build/unpacked/Texel.vst3
build/vst3/texel-check "$PWD/build/unpacked/Texel.vst3"
(cd "$out" && sha256sum -- *.tgz *.html *.zip > SHA256SUMS && sha256sum -c SHA256SUMS)
