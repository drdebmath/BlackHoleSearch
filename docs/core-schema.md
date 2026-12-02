# Core CLI and JSON schema

`ring-bhs` is the native front end of the deterministic Rust core (`crates/bhs-core`).
The same core is compiled to WebAssembly (`crates/bhs-wasm`, packaged in `assets/wasm/`).
`scripts/check-wasm-parity.mjs` asserts that both give identical results.

```text
crates/bhs-core   pure deterministic library (Divide ring protocol, general-graph BHS), no CLI/WASM code
crates/bhs-cli    native binary `ring-bhs` (build: cargo build --release -p bhs-cli --bin ring-bhs)
crates/bhs-wasm   wasm-bindgen bindings → assets/wasm/ring_bhs.{js,d.ts}, ring_bhs_bg.wasm (scripts/build.sh)
```

All commands print one JSON line on stdout; diagnostics go to stderr. `--out FILE`
additionally writes the full run/verification file. A flag always takes a value
(`--flag value`); unknown positional arguments are an error.

**Exit codes:** `0` solved/passed · `1` failed · `2` incomplete (or still running), usage
error or invalid configuration (message `error: …` on stderr, nothing on stdout).

---

## `ring-bhs divide run`

Two-agent asynchronous Divide protocol on a ring with home `v0`.

| Flag | Default | Meaning |
|---|---|---|
| `--nodes N` | required | ring size, `3..=200` |
| `--hole H` | required | black-hole node, `1..N-1` (never home `v0`) |
| `--policy P` | `round-robin` | `round-robin`, `random`, `favor0`, `favor1` |
| `--seed S` | `1` | seed for `--policy random` |
| `--schedule 0,1,…` | – | explicit agent activation script; overrides `--policy` |
| `--max-steps K` | `1000000` | step budget; running out ends the run as `running` with a `note` |
| `--out FILE` | – | write the replayable run file (`format: "ring-bhs-divide-run"`, `version: 1`) |

Output fields: `algorithm` (`"divide"`), `nodes`, `black_hole`, `outcome`
(`running|solved|failed`), `complete` (run finished), `note` (error/budget text or
`null`), `steps`, `moves` (`[a0, a1]`), `total_moves`, `alive` (`[bool, bool]`),
`known_hole` (`[a0, a1]`, node or `null`), `rounds` (highest stage reached).

## `ring-bhs divide verify`

Exhaustive check over every interleaving of atomic actions.

| Flag | Default | Meaning |
|---|---|---|
| `--nodes N` | required | ring size, `3..=24` for the checker |
| `--hole H` | all of `1..N-1` | check one hole, or every hole |
| `--out FILE` | – | write `{algorithm, check, nodes, passed, results[]}` |

Stdout: `{"nodes", "passed", "cases", "max_moves"}`. Each `results[]` entry:
`nodes`, `black_hole`, `passed`, `states`, `terminal_states`, `min_moves`,
`max_moves`, `max_steps`, `max_stage`, `error` (`null` when passed). Progress per
case is printed to stderr. Exit `0` only if every case passed.

`ring-bhs divide replay FILE` re-executes a run file and prints the `divide run`
summary with `note: "replayed and validated"`.

---

## `ring-bhs graph run`

General-graph Black Hole Search (port-labelled graphs, labelled nodes).

### Topology

| Flag | Default | Meaning |
|---|---|---|
| `--topology T` | `ring` | `ring`, `tree`, `grid`, `complete`, `hypercube`, `arbitrary`; shorthands `tree:B`, `grid:RxC`, `hypercube:D`, `arbitrary:u-v,…` |
| `--nodes N` | ring 8, tree 7, complete 5 | node count (grid: factored into a near-square grid; hypercube: power of two; arbitrary: `max vertex + 1`) |
| `--rows R --cols C` | grid default 3×3 | grid shape |
| `--dim D` | hypercube default 3 | hypercube dimension |
| `--branching B` | `2` | tree branching factor |
| `--edges u-v,…` | required for `arbitrary` | edge list (`u:v` also accepted) |

Limits: nodes `2..=256` (ring and complete `3..=256`), hypercube dimension `1..=8`,
no self-loops, edges in range, graph must be connected.

### Agents, timing, communication

| Flag | Default | Meaning |
|---|---|---|
| `--agents K` | ring/tree: `max(2, holes+1+faults)`; other: `max(4, holes+3+faults)`; explicit placement: its length | agent count, `1..=64` |
| `--timing` | `async` | `sync` or `async` |
| `--policy` | `round-robin` | `round-robin`, `random`, `adversarial` (async scheduler) |
| `--seed S` | `1` | seed for `random` |
| `--placement` | `rooted` | `rooted` (home 0), `rooted:H`, `dispersed`, `explicit:v1,v2,…`; start vertices are never holes |
| `--comm` | `whiteboard` | `whiteboard`, `f2f` (alias `local`), `tokens` |
| `--tokens-per-agent T` | `2` | pebbles per agent for `tokens` |

### Hazards and faults

| Flag | Default | Meaning |
|---|---|---|
| `--hole H` / `--holes h1,h2,…` | ring `N/2`, others `N-1` (none if `--black-links` given) | hole vertices; at least one hole or black link is required |
| `--hole-kind` | `black` | `black` or `gray` |
| `--gray-period P`, `--gray-active-phase A` | `2`, `1` | gray-hole schedule (both `>= 1`) |
| `--gray-pattern 1,0,…` | – | explicit active/dormant cycle (needs ≥ 1 active entry; replaces period/phase) |
| `--black-links u-v,…` | – | edges that absorb agents; at most 4; cannot be combined with vertex holes |
| `--crash a@step,…` | step `3` if omitted | agent crashes at a step |
| `--weak-byzantine a,…`, `--strong-byzantine a,…` | – | Byzantine agents (an agent has one fault role) |
| `--fault-bound F` | number of Byzantine agents | must cover all configured Byzantine agents |
| `--dynamics` | `static` | `static`, `1-interval`, `1-interval-seeded:S`, `periodic:K` (`K >= 2`) |
| `--max-steps K` | `10000` | step budget, at most `200000` |
| `--out FILE` | – | write the run file (`format`, `version`, `config`, `summary`, `events`) |

Further validation: the graph must stay connected once vertex holes and black links are
removed; gray holes require `--timing sync` and cannot be combined with crashes.

### Output (`summary`)

`algorithm` (`"graph_bhs"`), `topology`, `nodes`, `edges`, `timing`, `policy`,
`placement`, `comm`, `node_memory`, `node_ids`, `knowledge{n,m,k,expected_holes,
expected_black_links,fault_bound}`, `dynamics`, `hole_kind`, `holes`, `black_links`,
`agents`, `initial_positions`, `faults{crash,weak_byzantine,strong_byzantine}`,
`outcome` (`running|solved|failed|incomplete`), `complete`, `steps`, `rounds`,
`total_moves`, `moves[]`, `alive[]`, `crashed[]`, `honest_survivors`, `honest_lost`,
`tokens_held[]`, `tokens_at_nodes[]`, `discovered_holes`, `discovered_black_links`,
`metrics{whiteboard_writes, f2f_exchanges, token_placements, token_pickups,
temporal_delays, gray_hole_passes, gray_hole_absorptions, black_link_absorptions,
byzantine_lies, forged_id_events, arbitrary_moves}`, `dropped_events`, `note`.

Outcomes: `solved` — every honest survivor terminated with the correct hazard set;
`failed` — the protocol ended wrongly (e.g. all honest agents lost); `incomplete` —
no further progress is possible or the `--max-steps` budget ran out.

---

## Native / WASM parity

`scripts/check-wasm-parity.mjs` feeds the config recorded by a native `graph run` to
`GraphEngine` and compares `summary` deeply; it replays native Divide run files in
`DivideEngine` and compares `verify_divide` with `divide verify`. The one intended
difference: when only the step budget stops a run, native reports `incomplete` and the
interactive `GraphEngine` stays `running`.
