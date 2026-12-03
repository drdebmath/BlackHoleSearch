#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
TARGET="${CARGO_TARGET_DIR:-target}"
cargo build --locked --release --target wasm32-unknown-unknown -p bhs-wasm
wasm-bindgen --target web --out-dir assets/wasm --out-name ring_bhs "$TARGET/wasm32-unknown-unknown/release/bhs_wasm.wasm"
# index.html preloads the module graph and the core.
node scripts/preload.mjs
