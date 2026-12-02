# BlackHoleSearch Feature, Assumption & Visual Plan

*Centralized master plan: `/Users/debasish/Research/lean-hub/builds/simulator-master-plan.md` · Visual design plan (Fable): `/Users/debasish/Research/lean-hub/builds/simulator-visual-design-plan.md`.*

## Current Status & Open PR Alignment
- **Local vs `origin/main`:** Local checkout (`ec5047f`, June legacy Cytoscape JS) is **84 commits behind `origin/main`** (`0ffa4ef`, which already introduced the Rust/WASM ring-BHS engine `core/src/{lib,timed}.rs` and moved the legacy JS to `legacy/`). Fast-forward `main` first and update `lean-hub/simulators.py` (prereq **P5**).
- **Open PRs:**
  - **#4 (`O2: Add Divide two-agent baseline`, MERGEABLE):** Strongly aligned with Mobility Matters (Dobrev et al. Algorithmica 2007: asynchronous atomic interleavings, known `n`, co-located 2 honest agents, per-node whiteboards with `unexplored`/`active`/`safe` ports, pure `decide(memory, whiteboard, n)` blind to hole location, native `ring-bhs` CLI + exhaustive checker up to `n=24`). Honest caveats documented (fixed IDs/directions, ring-only). **Merge PR #4 after P5 and wire `ring-bhs` into `lean-hub/simulators.py`!**

## Target Structure Alignment
- Reorganize `core/` into the standard workspace layout (`crates/bhs-core`, `crates/bhs-algorithms`, `crates/bhs-cli`, `crates/bhs-wasm`) with one native JSON CLI (`target/release/bhs`) supporting `timed-scouts`, `one-two-two`, `two-forward-one-back`, `divide`, and upcoming general-graph protocols (retiring the legacy JS `headless.mjs` fallback in `simulators.py`).
- Add `docs/core-schema.md`, `fixtures/`, `scripts/check-wasm-parity.mjs`, and vendored `web/kit/` (replacing the 14-line minified dark-only `assets/style.css`).

## Missing Mobility Matters Assumptions (`mobile-agents-on-graphs`)
Tracked as MCP `sim_tasks` (`simulator="blackhole"`):
1. **`structure:rust-workspace-cli` (post-P5 & PR #4):** Unify `core/` into `crates/bhs-{core,cli,wasm}` exposing JSON CLI for all ring engines + `Divide`, and switch `lean-hub/simulators.py` from `headless.mjs` to native `target/release/bhs`.
2. **`topology:arbitrary,tree,grid,complete,hypercube`:** Port-labelled general-graph BHS engine in `bhs-core` (replacing the legacy JS teaching prototype with true round-based protocols).
3. **`timing:async` & `initial:dispersed`:** Asynchronous adversarial scheduler for general-graph BHS + scattered/dispersed initial agent placements (beyond co-located homebase).
4. **`communication:local,tokens` & `node-memory:none`:** Face-to-face (no whiteboard) and movable-token BHS communication models.
5. **`faults:strong-byzantine,crash` & `hole:gray,multiple,black-link`:** Strong Byzantine faults (movement deviations / forged IDs), crash faults, intermittent gray holes, multiple black holes, and black links.
6. **`dynamics:temporal`:** Dynamic/temporal ring and graph BHS.

## Visual Plan (Fable Tasks B1–B8, aligned to LCMmodel)
- **B1–B2:** Rewrite minified `assets/style.css` on vendored `assets/kit/{tokens.css,chrome.css,icons.js}` with `system → light → dark` theme; fix semantic clashes (Byzantine = `--f-byzantine` crimson, safe = `--e-safe` green, hole = `--n-hole` + dashed `--danger` ring); move from scrolling 3-column dashboard to LCM's non-scrolling canvas-first SVG shell.
- **B3–B5:** Top toolbar transport + bottom `#timeline` scrubber + unified shortcuts (`B` show hole, `L` log drawer); declarative `assets/settings.js` via `settings-kit.js`; `#inspector` (node whiteboards + agent knowledge), observer-only overlay tags, and 4-beat per-round animation.
- **B6–B8:** Shareable links, `?embed`, generated `docs.html` flowcharts (linking `PROOF.md`), headless Chrome checks (`B7`), and non-ring layouts + async in-transit tokens + gray-hole/black-link/temporal visual marks (`B8`).
