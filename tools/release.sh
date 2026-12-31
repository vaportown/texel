#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Run the preflight from a clean checkout of main. GitHub Actions uses
# its repository token to publish the assets from the same workflow run.
set -euo pipefail
fail() { echo "$1" >&2; exit 1; }
cd "$(dirname "$0")/.."
repo=vaportown/texel
version=$(jq -r .version package.json)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'Expected a three-part version.'
tag="v$version"
sha=$(git rev-parse HEAD)
check_tip() {
  [[ $(gh api "repos/$repo/git/ref/heads/main" --jq .object.sha) == "$sha" ]] || fail 'Check out the current main commit.'
}
# matching-refs uses a prefix. Only the exact version owns this name.
check_available() {
  [[ $(gh api "repos/$repo/git/matching-refs/tags/$tag" \
    --jq "map(select(.ref == \"refs/tags/$tag\")) | length") == 0 ]] || fail 'This release tag exists or could not be verified.'
}
check_tag() {
  [[ $(gh api "repos/$repo/git/ref/tags/$tag" --jq .object.sha) == "$sha" ]] || fail 'The release tag does not match the tested commit.'
}
check_tip
case "${1:-}" in
  --check|--publish)
    [[ -z $(git status --porcelain) ]] || fail 'Use a clean checkout.'
    # The settings API needs Administration read. Keep that privilege out
    # of the publishing job, which only needs Contents write.
    [[ $(gh api "repos/$repo/immutable-releases" --jq .enabled) == true ]] || fail 'Check immutable release settings.'
    check_available
    echo "Ready for $tag at $sha."
    if [[ $1 == --publish ]]; then
      gh workflow run check.yml --repo "$repo" --ref main -f publish=true -f expected_head="$sha"
    fi
    exit 0 ;;
  --from-actions)
    [[ $GITHUB_REPOSITORY == "$repo" && $GITHUB_EVENT_NAME == workflow_dispatch ]] || fail 'Run this job in the Texel release workflow.'
    [[ $GITHUB_SHA == "$sha" && $EXPECTED_HEAD == "$sha" && $GITHUB_REF == refs/heads/main ]] || fail 'The preflight commit differs from the requested release.' ;;
  *) echo 'Run bash tools/release.sh --check or --publish.' >&2; exit 2 ;;
esac

cd dist/release
files=("Texel-$version-linux-x86_64-vst3.zip" "Texel-$version-presets.zip" Texel.html "vaportown-texel-$version.tgz")
sha256sum "${files[@]}" | sort > ../expected
sort SHA256SUMS | cmp - ../expected
files+=(SHA256SUMS)
check_available
gh release create "$tag" --repo "$repo" --draft --title "Texel $version" --target "$sha" \
  --notes-file ../../RELEASE.md "${files[@]}"
# Inspect the draft before making the version immutable. Never replace an
# existing asset on a retry. A failed upload leaves a draft to inspect.
inspect() {
  gh release view "$tag" --repo "$repo" --json tagName,isDraft,targetCommitish,assets \
    | jq -er --arg tag "$tag" --arg sha "$sha" --argjson draft "$1" \
    'select(.tagName == $tag and .targetCommitish == $sha and .isDraft == $draft)
     | .assets[] | [.name,.digest] | @tsv' | sort > ../remote
  sha256sum "${files[@]}" | awk '{print $2 "\tsha256:" $1}' | sort | cmp - ../remote
}
inspect true
check_tip
# Claim the tag with create-only semantics. A draft's targetCommitish
# cannot prove which commit the tag will name at publication.
check_available
gh api "repos/$repo/git/refs" --method POST -f "ref=refs/tags/$tag" -f "sha=$sha" --silent
check_tag
gh release edit "$tag" --repo "$repo" --draft=false --latest
inspect false
check_tag
[[ $(gh api "repos/$repo/releases/tags/$tag" --jq .immutable) == true ]] || fail 'Could not verify release immutability.'
