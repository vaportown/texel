#!/bin/sh
# SPDX-License-Identifier: MIT
set -eu
cd "$(dirname "$0")/.."
sh tools/wasm.sh --compile-only
"${CXX:-c++}" -std=c++17 -O1 -ffp-contract=off -Icore -Wall -Wextra -Werror \
  -fno-omit-frame-pointer -fsanitize=address,undefined -fno-sanitize-recover=all \
  test/check.cpp -o build/core-check
node tools/test-core.mjs
"${CXX:-c++}" -std=c++17 -O1 -ffp-contract=off -Icore -Iplugin -Wall -Wextra -Werror \
  -fno-omit-frame-pointer -fsanitize=address,undefined -fno-sanitize-recover=all \
  test/performance.cpp -o build/program-check
node tools/test-performance.mjs
