#!/bin/sh
# Compile the same C++ as the plug-in. A Rust toolchain also supplies wasm-ld.
set -eu
cd "$(dirname "$0")/.."
cxx=${WASM_CXX:-clang++}
if [ -z "${WASM_CXX:-}" ] && [ -x /opt/homebrew/opt/llvm/bin/clang++ ]; then
  cxx=/opt/homebrew/opt/llvm/bin/clang++
fi
linker=${WASM_LD:-wasm-ld}
if ! command -v "$linker" >/dev/null; then
  tc=$(rustup which rustc)
  linker="$(dirname "$(dirname "$tc")")/lib/rustlib/$("$tc" -vV | sed -n 's/host: //p')/bin/gcc-ld/wasm-ld"
fi
mkdir -p build
"$cxx" --target=wasm32 -std=c++17 -c -ffreestanding -fno-exceptions -fno-rtti \
  -Wall -Wextra -Werror -O3 -fno-math-errno -ffp-contract=off core/Bridge.cpp -o build/bridge.o
"$linker" --no-entry --strip-all --export-memory --export=left --export=right --export=patch \
  --export=load --export=reset --export=param --export=on --export=off --export=active \
  --export=bend --export=pressure --export=wheel --export=pedal \
  --export=process build/bridge.o -o build/texel.wasm
if [ "${1:-}" != "--compile-only" ]; then node tools/embed.mjs; fi
