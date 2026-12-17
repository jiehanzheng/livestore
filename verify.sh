#!/bin/sh
# Run in a fresh scratch directory containing this verifier's Git archive.
set -eu
bundle=$1
test ! -e source
test ! -e verified
printf '%s  %s\n' 3900ddaa0e77e83248fcfa32164347da28d22045f4b845bbbfe1d0a13105924c "$bundle" | shasum -a 256 -c -
git clone --branch stable-sdk "$bundle" source
git -C source fsck --connectivity-only --no-dangling
npm ci --prefix "$PWD/stock-tools" --no-audit --no-fund
npm ci --prefix "$PWD/platform-tools" --no-audit --no-fund
export PATH="$PWD/stock-tools/node_modules/.bin:$PATH"
export PNPM_STOCK="$PWD/stock-tools/node_modules/.bin/pnpm"
export PNPM_PLATFORM="$PWD/platform-tools/node_modules/.bin/pnpm"
export GIT_AUTHOR_NAME='Local SDK verification' GIT_AUTHOR_EMAIL='verification@example.invalid'
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
test "$(node --version)" = v24.22.3
test "$(bun --version)" = 1.3.13
test "$("$PNPM_STOCK" --version)" = 12.15.0
test "$("$PNPM_PLATFORM" --version)" = 12.16.0
test "$(git -C source rev-parse HEAD)" = 397e4b210e1870d6a6ba190511d609d915c514b2
git -C source cat-file -e '3f34c39a141740b982592164f55e7a712da56319^{commit}'
test -z "$(git -C source status --porcelain --ignored --untracked-files=all)"
python3 source/scripts/maintained-sdk/build.py "$PWD/verified"
test -z "$(git -C source status --porcelain --ignored --untracked-files=all)"
printf '%s  %s\n' 4fde840f201db2e97257d1cf33adaf0efeb6350af414e3d82417cbb687d69ea3 verified/stable-sdk/candidate-artifact-inventory.json | shasum -a 256 -c -
node --test export-controls.test.mjs

