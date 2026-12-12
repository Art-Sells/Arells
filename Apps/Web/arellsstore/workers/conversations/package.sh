#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

npm exec --yes --package=esbuild@0.25.12 -- esbuild workers/conversations/handler.ts \
  --bundle --platform=node --target=node22 --format=cjs \
  --outfile=dist/conversations-worker/index.js
zip -q -j dist/conversations-worker/worker.zip dist/conversations-worker/index.js
