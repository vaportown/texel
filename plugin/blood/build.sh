#!/bin/sh
# SPDX-License-Identifier: MIT
set -eu
cd "$(dirname "$0")"
blood --version | grep -F 'blood 0.0.29 '
blood check --offline
blood test --offline
mkdir -p ../../build
blood build --release --offline --target wasm32-unknown-unknown --emit cdylib -o ../../build/dials.wasm
cp ../../build/dials.wasm dials.wasm
chmod 0644 dials.wasm
shasum -a 256 package.blood dials.blood build.sh dials.wasm > SHA256SUMS
