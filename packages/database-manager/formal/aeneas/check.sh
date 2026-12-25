#!/usr/bin/env bash
# Check the extract before compiling any handwritten proofs against it.
set -euo pipefail
cd "$(dirname "$0")"
./regenerate.sh --check

# On a fresh checkout fetch just the Mathlib imports of Aeneas and our proofs.
# Building the cache CLI also materializes the pinned Lake packages.
if [[ ! -f .lake/packages/mathlib/.lake/build/lib/lean/Mathlib/Init.olean ]]; then
    lake build cache
    backend=.lake/packages/aeneas/backends/lean
    imports=$(find "$backend/Aeneas" "$backend/AeneasMeta" LibraryRust -name '*.lean' \
        -exec sed -nE 's/^(public |private |meta )*import (Mathlib\.[A-Za-z0-9_.]+).*/\2/p' {} + |
        sort -u)
    printf '%s\n' "$imports" | xargs lake exe cache get
fi

lake build
lake env lean --run ../Replay.lean LibraryRust
