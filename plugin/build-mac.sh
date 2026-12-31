#!/bin/bash
# SPDX-License-Identifier: MIT
# Build and test without installing into a host's plug-in search path.
set -euo pipefail
fail() { echo "$1" >&2; exit 1; }
source_dir=$(cd "$(dirname "$0")" && pwd)
out=${1:-"$source_dir/../build/vst3"}
: "${VST3_SDK:?Set VST3_SDK to your Steinberg VST 3 SDK checkout.}"
export DEVELOPER_DIR=${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}
cmake -S "$source_dir" -B "$out" -DVST3_SDK="$VST3_SDK" \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_DEPLOYMENT_TARGET=13.0 \
  '-DCMAKE_OSX_ARCHITECTURES=arm64;x86_64'
cmake --build "$out" --config Release --target Texel validator texel-check -j "${JOBS:-4}"
out=$(cd "$out" && pwd)
plugin="$out/VST3/Release/Texel.vst3"
codesign --force --sign - --timestamp=none "$plugin"
codesign --verify --strict --all-architectures "$plugin"
archs=$(lipo -archs "$plugin/Contents/MacOS/Texel")
[[ $archs == "x86_64 arm64" || $archs == "arm64 x86_64" ]] || fail 'Expected a universal arm64 and x86_64 plug-in.'
"$out/bin/Release/validator" "$plugin"
"$out/texel-check" "$plugin"
node "$source_dir/compare.mjs" "$out/texel-check" "$plugin"
