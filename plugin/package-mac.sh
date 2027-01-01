#!/bin/bash
# SPDX-License-Identifier: MIT
set -euo pipefail
umask 077
export DEVELOPER_DIR=${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}
here=$(cd "$(dirname "$0")" && pwd -P)
out=${2:-"$here/../build/vst3"}
tools=${VST3_TOOLS:-"$out"}
if [[ $# -lt 1 || $# -gt 2 ]]; then
  echo 'Run bash plugin/package-mac.sh --local|--sign|--release|--resume|--verify with optional -dmg suffix [build directory]' >&2
  exit 2
fi
exec node "$here/package-release.mjs" "$1" "$out" Texel 544558454C314A7D996C8D734EC251A3 \
  "$here/compare.mjs" Texel-LICENSE.txt "$here/../LICENSE" Blood-LICENSE.txt "$here/blood/Blood-LICENSE.txt" \
  Steinberg-LICENSE.txt "$tools/Steinberg-LICENSE.txt"
