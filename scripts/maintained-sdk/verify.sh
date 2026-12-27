#!/bin/sh
set -eu
if [ "$#" -ne 1 ]; then
  echo 'Usage: sh scripts/maintained-sdk/verify.sh NEW_OUTPUT_DIRECTORY' >&2
  exit 2
fi
producer=$(cd "$(dirname "$0")" && pwd -P)
mkdir "$1"
cd "$1"
mkdir stock-tools
cp "$producer/stock-tools/package.json" "$producer/stock-tools/package-lock.json" stock-tools/
npm ci --prefix "$PWD/stock-tools" --no-audit --no-fund
export PATH="$PWD/stock-tools/node_modules/.bin:$PATH"
python3 "$producer/build.py" "$PWD/verified"
