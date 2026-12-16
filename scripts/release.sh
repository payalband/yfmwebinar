#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only

set -euo pipefail

#---------------------------------------------
# MiroTalk LK Release Script
#
# Usage: scripts/release.sh 1.3.0
#
# Run it once package.json and CHANGELOG.md are ready (see "Releasing" in
# docs/development.md). It checks everything first, asks before changing
# anything, then commits, tags, pushes and publishes the GitHub release.
#---------------------------------------------

info()    { printf '✅ \033[32m[INFO]\033[0m %s\n' "$*"; }
warning() { printf '⚠️ \033[33m[WARNING]\033[0m %s\n' "$*"; }
error()   { printf '❌ \033[31m[ERROR]\033[0m %s\n' "$*" >&2; exit 1; }

VERSION="${1:-}"
TAG="v$VERSION"
RELEASE_FILES=(CHANGELOG.md package.json package-lock.json)

[[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || error "Usage: $0 <version>, e.g. $0 1.3.0"

cd "$(dirname "$0")/.."

command -v gh >/dev/null || error "The GitHub CLI (gh) is needed: https://cli.github.com"
gh auth status >/dev/null 2>&1 || error "Sign in to the GitHub CLI first: gh auth login"

#---------------------------------------------
# Checks
#---------------------------------------------

[[ $(git branch --show-current) == main ]] || error "Releases are made from main."

git fetch --quiet --tags origin main
git merge-base --is-ancestor origin/main HEAD || error "main is behind origin/main: pull first."
if git rev-parse --quiet --verify "refs/tags/$TAG" >/dev/null; then
    error "The tag $TAG already exists."
fi

# Only the release files may have changes, so nothing unrelated slips into the release commit.
OTHER_CHANGES=$(git status --porcelain | grep -vE "^[ M][ M] (CHANGELOG\.md|package\.json|package-lock\.json)$" || true)
[[ -z $OTHER_CHANGES ]] || error "Commit or stash these changes first:"$'\n'"$OTHER_CHANGES"

# The app reports this version (e.g. the Sentry release), so it must match the tag.
for file in package.json package-lock.json; do
    found=$(node -p "require('./$file').version")
    [[ $found == "$VERSION" ]] || error "$file says $found. Run: npm version $VERSION --no-git-tag-version"
done

grep -q "^## \[$VERSION\] - [0-9]\{4\}-[0-9]\{2\}-[0-9]\{2\}$" CHANGELOG.md ||
    error "CHANGELOG.md has no '## [$VERSION] - YYYY-MM-DD' section."
grep -q "^\[Unreleased\]: .*/compare/$TAG\.\.\.HEAD$" CHANGELOG.md ||
    error "CHANGELOG.md's [Unreleased] link should compare from $TAG."
grep -q "^\[$VERSION\]: " CHANGELOG.md || error "CHANGELOG.md has no [$VERSION] link at the bottom."

NOTES=$(awk -v heading="## [$VERSION]" 'index($0, heading) == 1 {f=1; next} /^## \[/ {f=0} f' CHANGELOG.md)
[[ -n ${NOTES//[[:space:]]/} ]] || error "CHANGELOG.md's [$VERSION] section is empty."

# CI must be green on what's already on GitHub; the release commit only touches the release files.
CI_SHA=$(git rev-parse origin/main)
CI_RESULTS=$(gh run list --commit "$CI_SHA" --json status,conclusion --jq '.[] | "\(.status) \(.conclusion)"')
if [[ -z $CI_RESULTS ]]; then
    warning "No CI run found for ${CI_SHA:0:7} (skipped with [skip ci]?): check the last one is green."
elif grep -qv "^completed success$" <<<"$CI_RESULTS"; then
    error "CI isn't green on ${CI_SHA:0:7} yet: gh run list --commit $CI_SHA"
else
    info "CI is green on ${CI_SHA:0:7}."
fi

#---------------------------------------------
# Release
#---------------------------------------------

echo
echo "Release notes for $TAG:"
echo "$NOTES"
echo
read -r -p "Commit, tag $TAG, push to origin and publish the GitHub release? [y/N] " answer
[[ $answer =~ ^[Yy]$ ]] || error "Cancelled; nothing was changed."

if git diff --quiet HEAD -- "${RELEASE_FILES[@]}"; then
    info "The release files are already committed."
else
    git commit --quiet -m "[mirotalk-lk] - docs(changelog): release $VERSION" -- "${RELEASE_FILES[@]}"
    info "Committed: [mirotalk-lk] - docs(changelog): release $VERSION"
fi

git tag "$TAG"
git push --atomic origin main "$TAG"
info "Pushed main and $TAG."

gh release create "$TAG" --verify-tag --title "$TAG" --notes "$NOTES"
info "Released $TAG: https://github.com/miroslavpejic85/mirotalk-lk/releases/tag/$TAG"
