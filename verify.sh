#!/bin/sh
# Never share an output directory with the source or a prior receipt.
set -eu
bundle=$1
out=$2
producer=$(cd "$(dirname "$0")" && pwd -P)
test -z "$(git -C "$producer" status --porcelain --ignored --untracked-files=all)"
revision=$(git -C "$producer" rev-parse HEAD)
case "$bundle" in /*) ;; *) bundle="$PWD/$bundle" ;; esac
mkdir "$out"
cd "$out"
git -C "$producer" archive "$revision" > recipe.tar
tar -xf recipe.tar
npm ci --prefix "$PWD/stock-tools" --no-audit --no-fund
npm ci --prefix "$PWD/platform-tools" --no-audit --no-fund
export PATH="$PWD/stock-tools/node_modules/.bin:$PATH"
export PNPM_STOCK="$PWD/stock-tools/node_modules/.bin/pnpm"
export PNPM_PLATFORM="$PWD/platform-tools/node_modules/.bin/pnpm"
export GIT_AUTHOR_NAME='Local SDK verification' GIT_AUTHOR_EMAIL='verification@example.invalid'
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
node verify.mjs "$bundle" "$revision"
