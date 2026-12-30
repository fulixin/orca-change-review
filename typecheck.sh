#!/bin/sh
set -eu
cd "$(dirname "$0")"
tools=$(mktemp -d)
trap 'python3 -I -c "import shutil,sys; shutil.rmtree(sys.argv[1])" "$tools"' EXIT
npm install --prefix "$tools" --ignore-scripts --no-audit --no-fund --prefer-offline typescript@5.9.3 @types/node@26.6.12
"$tools/node_modules/.bin/tsc" -p . --typeRoots ".orca/types,$tools/node_modules/@types" \
  --types orca,orca-host,orca-worker,orca-frame,orca-testing,orca-services,node
