#!/bin/bash
# SPDX-License-Identifier: MIT
set -euo pipefail
fail() { echo "$1" >&2; exit 1; }
mode=${1:-}
case "$mode" in
  --local) suffix=-local ;;
  --release)
    : "${APPLE_DEVELOPER_ID:?Set the Developer ID Application identity.}"
    : "${APPLE_INSTALLER_ID:?Set the Developer ID Installer identity.}"
    : "${NOTARY_PROFILE:?Set the saved notarytool profile name.}"
    [[ $APPLE_DEVELOPER_ID == "Developer ID Application:"* ]] || fail 'Expected a Developer ID Application identity.'
    [[ $APPLE_INSTALLER_ID == "Developer ID Installer:"* ]] || fail 'Expected a Developer ID Installer identity.'
    [[ ${APPLE_DEVELOPER_ID#*:} == "${APPLE_INSTALLER_ID#*:}" ]] || fail 'Choose Application and Installer identities from the same team.'
    suffix= ;;
  *) echo "Usage: bash plugin/package-mac.sh --local|--release [build-directory]" >&2; exit 2 ;;
esac

export DEVELOPER_DIR=${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}
here=$(cd "$(dirname "$0")" && pwd)
out=$(cd "${2:-$here/../build/vst3}" && pwd)
source_bundle="$out/VST3/Release/Texel.vst3"
codesign --verify --strict --all-architectures "$source_bundle"
[[ -z $(find "$source_bundle" -type l -print -quit) ]] || fail 'Expected a bundle without symlinks.'
stage=$(mktemp -d "$out/texel-package.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/root"
bundle="$stage/root/Texel.vst3"
ditto --norsrc "$source_bundle" "$bundle"
chmod -R u+rwX,go+rX "$bundle"

plist="$bundle/Contents/Info.plist"
version=$(plutil -extract CFBundleShortVersionString raw "$plist")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'Expected a three-part version.'
[[ $(plutil -extract CFBundlePackageType raw "$plist") == BNDL ]] || fail 'Expected a bundle.'
[[ $(plutil -extract CFBundleIdentifier raw "$plist") == build.tune.texel ]] || fail 'Unexpected plug-in identifier.'
[[ $(plutil -extract LSMinimumSystemVersion raw "$plist") == 13.0 ]] || fail 'Expected macOS 13 as the minimum system.'
archs=$(lipo -archs "$bundle/Contents/MacOS/Texel")
[[ $archs == "x86_64 arm64" || $archs == "arm64 x86_64" ]] || fail 'Expected a universal arm64 and x86_64 plug-in.'
[[ $(xcrun vtool -show-build "$bundle/Contents/MacOS/Texel" | grep -c 'minos 13\.0$') == 2 ]] || fail 'Expected both slices to target macOS 13.'
resources="$bundle/Contents/Resources"
cmp "$resources/Texel-LICENSE.txt" "$here/../LICENSE"
cmp "$resources/Blood-LICENSE.txt" "$here/blood/Blood-LICENSE.txt"
cmp "$resources/Steinberg-LICENSE.txt" "$out/Steinberg-LICENSE.txt"
grep -q '544558454C314A7D996C8D734EC251A3' "$resources/moduleinfo.json"

product="Texel-$version-macOS$suffix.pkg"
receipt="$out/.$product.notary"
if [[ -e "$out/$product" || -e "$out/$product.sha256" || -e "$receipt" ]]; then
  echo "Package output exists. Choose a fresh build directory." >&2
  exit 1
fi

if [[ $mode == --release ]]; then
  codesign --force --timestamp --options runtime --sign "$APPLE_DEVELOPER_ID" "$bundle"
  codesign --display --verbose=4 "$bundle" 2>&1 | grep -Fx "Authority=$APPLE_DEVELOPER_ID"
else
  codesign --force --timestamp=none --sign - "$bundle"
fi
codesign --verify --strict --all-architectures "$bundle"
"$out/bin/Release/validator" "$bundle"
"$out/texel-check" "$bundle"
node "$here/compare.mjs" "$out/texel-check" "$bundle"

# Restrict an upgrade to its target folder, even if a user moved the previous bundle.
manifest="$stage/components.plist"
pkgbuild --analyze --root "$stage/root" "$manifest"
plutil -replace 0.BundleIsRelocatable -bool false "$manifest"
plutil -replace 0.BundleOverwriteAction -string upgrade "$manifest"
args=(--root "$stage/root" --component-plist "$manifest" --ownership recommended
      --install-location /Library/Audio/Plug-Ins/VST3 --identifier build.tune.texel.pkg --version "$version")
if [[ $mode == --release ]]; then
  args+=(--sign "$APPLE_INSTALLER_ID" --timestamp)
fi
pkg="$stage/$product"
pkgbuild "${args[@]}" "$pkg"
pkgutil --expand-full "$pkg" "$stage/expanded"
grep -Fq 'install-location="/Library/Audio/Plug-Ins/VST3"' "$stage/expanded/PackageInfo"
grep -Fq 'relocatable="false"' "$stage/expanded/PackageInfo"
[[ ! -e "$stage/expanded/Scripts" ]] || fail 'Installer scripts are unexpected.'
installed="$stage/expanded/Payload/Texel.vst3"
diff -qr "$bundle" "$installed"
codesign --verify --strict --all-architectures "$installed"
if [[ $mode == --release ]]; then
  pkgutil --check-signature "$pkg" | grep -F "$APPLE_INSTALLER_ID"
  # Preserve the exact candidate and request ID if submission or waiting
  # fails. The notary service can keep processing after a local timeout.
  mkdir -m 700 "$receipt"
  echo "Notarization records live in $receipt"
  candidate="$receipt/$product"
  mv "$pkg" "$candidate"
  xcrun notarytool submit "$candidate" --keychain-profile "$NOTARY_PROFILE" \
    --output-format plist >"$receipt/request.plist"
  request=$(plutil -extract id raw "$receipt/request.plist")
  xcrun notarytool wait "$request" --keychain-profile "$NOTARY_PROFILE" \
    --timeout 30m --output-format plist >"$receipt/result.plist"
  [[ $(plutil -extract status raw "$receipt/result.plist") == Accepted ]] || fail 'Apple did not accept the installer.'
  xcrun stapler staple "$candidate"
  xcrun stapler validate "$candidate"
  spctl --assess --type install --verbose=4 "$candidate"
  mv "$candidate" "$pkg"
fi
(cd "$stage" && shasum -a 256 "$product" >"$product.sha256")
ln "$pkg" "$out/$product"
ln "$pkg.sha256" "$out/$product.sha256"
echo "$out/$product"
