#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
cargo build --locked --release --target wasm32-unknown-unknown -p ring-bhs
wasm-bindgen --target web --out-dir assets/wasm --out-name ring_bhs target/wasm32-unknown-unknown/release/ring_bhs.wasm
