#!/usr/bin/env bash
# Extract the same source file compiled as database_domain::rules.
set -euo pipefail
cd "$(dirname "$0")"
case "${1:-}" in
    ""|--check) ;;
    *) echo "usage: $0 [--check]" >&2; exit 2 ;;
esac

tag=nightly-2026.12.08-0a8562f
charon_version='0.1.338 (3f69bd9f4c823f77943875ae377a43b7e2c3117a)'
export RUSTUP_TOOLCHAIN=nightly-2026-11-25
unset RUSTC_WRAPPER RUSTC_WORKSPACE_WRAPPER

tmp=$(mktemp -d "${TMPDIR:-/tmp}/library-aeneas.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
tools=${AENEAS_DIR:-"${XDG_CACHE_HOME:-$HOME/.cache}/aeneas/$tag"}
if [[ ! -d "$tools" && -z "${AENEAS_DIR:-}" ]]; then
    case "$(uname -s)-$(uname -m)" in
        Linux-x86_64)
            archive=aeneas-linux-x86_64.tar.gz
            sha=4919afe70ce37a8ca386b5426a2f4913b03db985ddf08a2a58f99a1573ea156f ;;
        Linux-aarch64)
            archive=aeneas-linux-aarch64.tar.gz
            sha=f1c50447abf9749fec04aaa05ae0e24db3c0df6f4c166a85049a27d6ec01c538 ;;
        Darwin-arm64)
            archive=aeneas-macos-aarch64.tar.gz
            sha=e28fcc91112c9617db91c869197583665fc15ba4f3c4f1cddb5e48f6456ef83e ;;
        *) echo "Set AENEAS_DIR to an installation of $tag." >&2; exit 1 ;;
    esac
    curl -fsSL --retry 3 -o "$tmp/$archive" \
        "https://github.com/AeneasVerif/aeneas/releases/download/$tag/$archive"
    (cd "$tmp" && echo "$sha  $archive" | shasum -a 256 --check)
    mkdir -p "$tmp/tools" "$(dirname "$tools")"
    tar -xzf "$tmp/$archive" -C "$tmp/tools"
    mv "$tmp/tools" "$tools"
fi
tools=$(cd "$tools" && pwd)
export PATH="$tools:$HOME/.cargo/bin:$PATH"
export DYLD_LIBRARY_PATH="$tools/libs${DYLD_LIBRARY_PATH:+:$DYLD_LIBRARY_PATH}"
export LD_LIBRARY_PATH="$tools/libs${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
if [[ $("$tools/aeneas" -version) != "aeneas $tag" ||
      $("$tools/charon" version) != "$charon_version" ]]; then
    echo "Expected Aeneas $tag with Charon $charon_version" >&2
    exit 1
fi

# A relative input path keeps source locations independent of the checkout.
(
    cd ../../domain/src
    charon rustc --preset=aeneas --sysroot default --abort-on-error \
        --dest-file "$tmp/library_rules.llbc" -- \
        --edition 2024 --crate-type lib --crate-name library_rules \
        --out-dir "$tmp" rules.rs
)
aeneas -backend lean -warnings-as-errors -abort-on-error -no-progress-bar \
    -sequential -dest "$tmp" "$tmp/library_rules.llbc"
out="$tmp/LibraryRules.lean"
if grep -En '(^|[[:space:]])(axiom|sorry|admit|opaque)([[:space:]]|$)' "$out"; then
    echo "Aeneas emitted an unverified declaration." >&2
    exit 1
fi

if [[ ${1:-} == --check ]]; then
    diff -u LibraryRust/Generated.lean "$out"
else
    cp "$out" LibraryRust/Generated.lean
fi
