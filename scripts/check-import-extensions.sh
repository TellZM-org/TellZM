#!/usr/bin/env bash
# Guard against the apps/web relative-import-extension trap (CLAUDE.md §11).
#
# apps/web uses webpack ("bundler") resolution: a `.js` specifier on a relative
# import CANNOT be resolved to a `.ts` source, so `next build` fails with
# "Module not found: Can't resolve './thing.js'". Crucially it fails ONLY at
# build time — `tsc --noEmit` tolerates it and the dev server never runs a full
# build — which is how it first surfaced during a PROD web build on 2026-07-29.
#
# The reverse direction (apps/api + packages, NodeNext, MUST end in `.js`) needs
# no guard here: NodeNext's own `tsc` errors on a missing extension, so the
# typecheck gate already catches it.
#
# Only files webpack actually bundles matter, so test files are excluded ( `.js`
# relative imports there are fine — vitest/vite resolve them and next build
# skips them).
set -euo pipefail
cd "$(dirname "$0")/.."

hits="$(grep -rnE "(from|import)\s*\(?\s*['\"]\.\.?/[^'\"]*\.js['\"]" \
  apps/web/src apps/web/app 2>/dev/null \
  | grep -vE "/__tests__/|\.test\.|\.spec\." || true)"

if [ -n "$hits" ]; then
  echo "✗ apps/web has .js relative imports in bundled code (breaks next build — use extensionless):"
  echo "$hits"
  echo
  echo "Import-extension check FAILED — see CLAUDE.md §11."
  exit 1
fi
echo "✓ import-extension check passed (apps/web bundled code)"
