#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

out=workers/conversations
npm exec --yes --package=esbuild@0.25.12 -- esbuild workers/conversations/handler.ts \
  --bundle --platform=node --target=node22 --format=cjs \
  --outfile="$out/index.js"
zip -q -j "$out/function.zip" "$out/index.js"
rm -f "$out/index.js"
echo "Wrote $out/function.zip"
