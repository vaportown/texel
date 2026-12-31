#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# A disposable fake forge records every write. No network or credentials.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/bin" "$root/tools" "$root/dist/release"
# Mismatched teams must stop before a build, signing, or a submission.
if APPLE_DEVELOPER_ID='Developer ID Application: A' APPLE_INSTALLER_ID='Developer ID Installer: B' \
  NOTARY_PROFILE='fixture' bash plugin/package-mac.sh --release "$root/absent" 2>"$root/log"; then
  exit 1
fi
grep -q 'from the same team' "$root/log"
cp tools/release.sh "$root/tools/"
cd "$root"
printf '{"version":"1.0.0"}\n' > package.json
export GITHUB_REPOSITORY=vaportown/texel GITHUB_EVENT_NAME=workflow_dispatch GITHUB_REF=refs/heads/main
export GITHUB_SHA=0123456789012345678901234567890123456789
export EXPECTED_HEAD=$GITHUB_SHA
export PATH="$root/bin:$PATH"
unset GH_TOKEN GITHUB_TOKEN
cat > bin/git <<'GIT'
#!/usr/bin/env bash
set -eu
[[ $* == 'rev-parse HEAD' ]] || exit 1
echo "$GITHUB_SHA"
GIT
cat > bin/gh <<'FORGE'
#!/usr/bin/env bash
set -euo pipefail
wrong=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
case "$1 $2" in
  'api repos/vaportown/texel/git/ref/heads/main') echo "$GITHUB_SHA" ;;
  'api repos/vaportown/texel/git/matching-refs/tags/v1.0.0')
    if [[ $CASE == early || -f ../tag ]]; then echo 1; else echo 0; fi ;;
  'api repos/vaportown/texel/git/ref/tags/v1.0.0')
    if [[ $CASE == early || $CASE == switched ]]; then echo "$wrong"; else cat ../tag; fi ;;
  'api repos/vaportown/texel/git/refs')
    [[ $* == *"ref=refs/tags/v1.0.0"* && $* == *"sha=$GITHUB_SHA"* ]] || exit 1
    [[ ! -e ../tag && $CASE != lost-race ]] || exit 1
    echo "$GITHUB_SHA" > ../tag ;;
  'api repos/vaportown/texel/releases/tags/v1.0.0') echo true ;;
  'release create')
    touch ../created
    if [[ $CASE == late ]]; then echo "$wrong" > ../tag; fi ;;
  'release view')
    draft=true
    if [[ -f ../published ]]; then draft=false; fi
    assets=$(sha256sum -- *.tgz *.zip *.html SHA256SUMS |
      jq -R -s 'split("\n") | map(select(length > 0) | split("  ") | {name:.[1],digest:("sha256:" + .[0])})')
    if [[ $CASE == corrupt ]]; then assets=$(jq '.[0].digest="wrong"' <<< "$assets"); fi
    jq -n --argjson assets "$assets" --arg sha "$GITHUB_SHA" --argjson draft "$draft" \
      '{assets:$assets,tagName:"v1.0.0",targetCommitish:$sha,isDraft:$draft}' ;;
  'release edit') touch ../published ;;
  *) echo "Unexpected forge call $*" >&2; exit 2 ;;
esac
FORGE
chmod +x bin/git bin/gh
[[ $(command -v gh) == "$root/bin/gh" ]] || exit 1
cd dist/release
touch Texel-1.0.0-linux-x86_64-vst3.zip Texel-1.0.0-presets.zip Texel.html vaportown-texel-1.0.0.tgz
sha256sum -- *.tgz *.zip *.html > SHA256SUMS
cd ../..
for scenario in early corrupt late lost-race switched; do
  if CASE=$scenario bash tools/release.sh --from-actions >log 2>&1 || [[ -e dist/published ]]; then
    echo "Unexpected publication for $scenario" >&2
    exit 1
  fi
  if [[ $scenario == early ]]; then [[ ! -e dist/created ]] || exit 1; else [[ -e dist/created ]] || exit 1; fi
  rm -f dist/created dist/tag
done
CASE=ok bash tools/release.sh --from-actions
[[ -f dist/published && $(cat dist/tag) == "$GITHUB_SHA" ]] || exit 1
echo 'Expected release published. Rejected tag conflicts and corrupt uploads.'
