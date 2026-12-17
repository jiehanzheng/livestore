#!/bin/sh
set -eu
if [ "$#" -ne 1 ]; then
  echo 'Usage: sh scripts/maintained-sdk/verify.sh NEW_OUTPUT_DIRECTORY' >&2
  exit 2
fi
producer=$(cd "$(dirname "$0")" && pwd -P)
mkdir "$1"
cd "$1"
for tools in stock-tools platform-tools; do
  mkdir "$tools"
  cp "$producer/$tools/package.json" "$producer/$tools/package-lock.json" "$tools/"
  npm ci --prefix "$PWD/$tools" --no-audit --no-fund
done
export PATH="$PWD/stock-tools/node_modules/.bin:$PATH"
export PNPM_STOCK="$PWD/stock-tools/node_modules/.bin/pnpm"
export PNPM_PLATFORM="$PWD/platform-tools/node_modules/.bin/pnpm"
python3 "$producer/build.py" "$PWD/verified"
