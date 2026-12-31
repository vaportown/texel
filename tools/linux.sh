#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
set -euo pipefail
cd "$(dirname "$0")/.."
: "${VST3_SDK:?Set VST3_SDK to your Steinberg VST3 SDK checkout.}"
out="$PWD/build/vst3"
cmake -S plugin -B "$out" -DVST3_SDK="$VST3_SDK" -DCMAKE_BUILD_TYPE=Release
cmake --build "$out" --target Texel validator texel-check -j "${JOBS:-3}"
bundle="$out/VST3/Release/Texel.vst3"
"$out/bin/Release/validator" "$bundle"
"$out/texel-check" "$bundle"
node plugin/compare.mjs "$out/texel-check" "$bundle"
cmp "$bundle/Contents/Resources/Texel-LICENSE.txt" LICENSE
cmp "$bundle/Contents/Resources/Steinberg-LICENSE.txt" "$VST3_SDK/LICENSE.txt"
