# Divide — two co-located agents (baseline)

**Paper.** S. Dobrev, P. Flocchini, G. Prencipe, N. Santoro, *Mobile Search for a
Black Hole in an Anonymous Ring*, Algorithmica 48(1):67–90 (2007); preliminary
version DISC 2001. Implemented: Section 2.2 (Cautious Walk, Rules 1–2) and
Section 3.1, **Algorithm 1 (Divide)**; Theorem 2 gives 2n log n + O(n) moves.
Code: [`crates/bhs-core/src/divide.rs`](../crates/bhs-core/src/divide.rs).

## Model assumptions (as implemented)

| Paper assumption | Here |
|---|---|
| Anonymous ring, known size n, home base v0 | `nodes` = n (3–200), home v0, oriented ring: port 0 → v+1, port 1 → v−1 |
| One black hole, destroys arriving agents without trace | `black_hole` ∈ 1..n−1, read **only** by the simulator |
| Two co-located agents; IDs from whiteboard access order | A1 (id 0) explores clockwise, A2 (id 1) counterclockwise |
| Asynchronous: every action finite, unpredictable | Adversarial scheduler chooses which enabled agent performs its next **atomic action** (read/write current whiteboard, then cross ≤ 1 edge). An agent in transit = an agent the scheduler has not run yet |
| Whiteboards, mutual exclusion, O(log n) bits | Per node: 2 port states (`unexplored`/`active`/`safe`) + one note (overwritten) |
| Problem: ≥ 1 survivor, all survivors know the hole | Checked at termination. The identifying agent leaves a `Found` note at its stopping node, so a surviving partner that later arrives also terminates knowing the hole (see Limitations) |

Agents decide with `divide::decide(memory, whiteboard, n)`, a pure function of
the agent's own memory and its current whiteboard. The test
`decisions_never_depend_on_the_hole` replays identical schedules with every
pair of hole positions and checks identical decisions until the first loss.

## Protocol mapping

| Algorithm 1 | `decide` |
|---|---|
| Step 1: split U_i into two contiguous halves | `split(r, l, n)`: U = nodes strictly between the clockwise frontier r and counterclockwise frontier l; clockwise half gets ⌈\|U\|/2⌉ |
| Step 2: explore own half with cautious walk | `Mode::Explore` + `Mode::ProbeReturn` (Rule 1); Rule 2 → `Event::Wait` (never occurs, checked) |
| Step 3: finisher crosses E_i along safe ports to the first node v without a safe port onward | `Mode::Travel` |
| Step 4: \|U_{i+1}\| = 1 → terminate; else write the split and round number at v (overwrite) | `Event::Identify` / `Event::Assign` |
| Step 5: proceed to round i+1 | traveler switches to `Explore` with its new target |
| Step 6: partner reads the message when (if) it returns to v | `Event::Adopt` (any newer round number read in `Explore`) |

## Flowchart

What each agent does, round by round (Algorithm 1 with cautious walk):

```mermaid
flowchart TD
    S(["Round i: split the unexplored path U_i into two halves"]) --> E["Explore own half in own direction"]
    E --> P{"Next port in my direction?"}
    P -- "safe" --> M["Move through it"]
    P -- "unexplored" --> C["Mark it active, step in, step straight back so it becomes safe, then step in again"]
    P -- "active" --> W["Wait: never leave through an active port"]
    M --> D{"Reached the end of my half?"}
    C --> D
    D -- "no" --> P
    D -- "yes" --> T["Walk back along safe ports towards the partner's side"]
    T --> V["Stop at the first node v with no safe port onward"]
    V --> U{"Unexplored nodes left between the two trails?"}
    U -- "exactly 1" --> F[["That node is the black hole: write Found at v and terminate"]]
    U -- "2 or more" --> A["Write the next split and round number on v's whiteboard"]
    A --> S
    R["Partner later reads the newer round at its frontier"] -.-> E
```

The agent whose half contains the black hole never finishes: it is lost
on its cautious step into the hole, or it is delayed, which looks the same
to its partner. Only the other agent reaches "Walk back".

## First exercise — hand trace: n = 6, black hole v4

Split of U₁ = {v1…v5}: |U₁| = 5, A1 gets {v1, v2, v3} (target v3), A2 gets
{v5, v4} (target v4). Schedule: alternate A1, A2 (the synchronous execution).
Ports are written `v·p` (port p at node v).

| # | Agent | Action | Whiteboards changed | Safe region (observer) | Notes |
|---|---|---|---|---|---|
| 1 | A1 | probe v0 → v1 | v0·0 active, v1·1 safe | v0, v1 | |
| 2 | A2 | probe v0 → v5 | v0·1 active, v5·0 safe | v0, v1, v5 | |
| 3 | A1 | return v1 → v0 (Rule 1) | v0·0 safe | | |
| 4 | A2 | return v5 → v0 | v0·1 safe | | |
| 5 | A1 | v0 → v1 (safe) | — | | |
| 6 | A2 | v0 → v5 (safe) | — | | |
| 7 | A1 | probe v1 → v2 | v1·0 active, v2·1 safe | + v2 | |
| 8 | A2 | probe v5 → v4 | v5·1 **active** | | **A2 destroyed at v4.** A1 is not told. |
| 9–13 | A1 | return to v1, advance, probe v3, return, advance | v1·0, v2·0 safe; v3·1 safe | + v3 | only A1 is enabled now |
| 14 | A1 | at v3 = target: area complete; travel v3 → v2 | — | | Step 3 |
| 15–17 | A1 | travel v2 → v1 → v0 → v5 along safe ccw ports | — | | v0·1 is safe (A2's step 4) |
| 18 | A1 | at v5: port v5·1 is **active**, not safe → stop | v5 note = `Found {hole: 4}` | | r = v3, l = v5: U₂ = {v4}, \|U₂\| = 1 → **hole = v4** |

Result: A1 survives and knows v4; A2 lost (one loss, as cautious walk
guarantees). Moves A1 = 13 (3 cautious triples + 4 travel), A2 = 4; 18
scheduler actions. A1 never read the black-hole position: it inferred v4
from |U₂| = 1. Encoded as `hand_trace_n6_hole4_round_robin` (Rust) and the
first test in `tests/divide.test.mjs` (Wasm), with identical numbers.

## Second trace — a delayed partner receives a new round (n = 10, hole v6)

Areas: A1 {v1…v5}, A2 {v9…v6}. The scheduler lets A2 explore only v9, then
delays it. A1 completes v1…v5, travels counterclockwise to v9, whose port
v9·1 is still unexplored → r = v5, l = v9, U₂ = {v6, v7, v8}. A1 writes
`Assign {stage 2, right_target v7, left_target v8}` at v9 and goes back to
explore v6, v7. When A2 next acts at v9 it reads round 2 and retargets v8
before moving. Continuing with alternating actions (60 in total):

| Action | Event |
|---|---|
| 25 | A1 at v9: U₂ = {v6, v7, v8}; writes round 2 (A1 → v7, A2 → v8) |
| 26 | A2 at v9 adopts round 2, target v8 |
| 32 | A2 completes v8 |
| 37 | A1 destroyed probing v6 (v5·0 stays active) |
| 42 | A2 travels clockwise to v5 (no safe port on): U₃ = {v6, v7}; writes round 3 (A1 → v6, A2 → v7) |
| 52 | A2 completes v7 |
| 60 | A2 at v5 again: U₄ = {v6}, \|U₄\| = 1 → identifies v6 |

Moves A1 = 28, A2 = 31. The round-3 note is still written although A1 is
gone: A2 cannot distinguish a lost partner from a slow one, exactly as the
paper's asynchrony requires. Encoded as `delayed_partner_adopts_the_new_round`.

## Verification

- **Every schedule** (`divide::verify`, `ring-bhs divide verify`, browser
  "Check all schedules"): depth-first search over the full reachable state
  graph (memories, liveness, whiteboards) under all interleavings. Fails on a
  cycle (non-termination), a Rule-2 wait, a black hole marked safe, both
  agents lost, or any survivor without the correct hole. Unit tests cover all
  holes for n = 3–11; the CLI/browser accept n ≤ 24.
- **Mutation check** (run during development, not committed): removing the
  Rule-1 return, letting the traveler cross active ports, or ignoring newer
  rounds each makes the exhaustive test fail.
- **Random interleavings** for n ∈ {16, 33, 64, 100}, 4 holes, 20 seeds.
- **Native ↔ Wasm**: the same fixtures in Rust and Node give identical moves,
  steps and verification counts.

Worst-case total moves over **all** schedules and holes (exact, from the
checker), next to 2n log₂ n:

| n | 5 | 8 | 11 | 16 | 20 | 24 |
|---|---|---|---|---|---|---|
| max moves | 17 | 43 | 77 | 127 | 187 | 235 |
| 2n log₂ n | 23 | 48 | 76 | 128 | 173 | 220 |

Consistent with Theorem 2's 2n log n + O(n); this is an observation on finite
instances, not a proof of the bound.

## CLI

```sh
cargo run --release --bin ring-bhs -- divide run --nodes 6 --hole 4 --out run.json
cargo run --release --bin ring-bhs -- divide run --nodes 30 --hole 17 --policy random --seed 7
cargo run --release --bin ring-bhs -- divide run --nodes 6 --hole 4 --schedule 0,1,0,1
cargo run --release --bin ring-bhs -- divide replay run.json
cargo run --release --bin ring-bhs -- divide verify --nodes 12 --out verify.json
```

Policies: `round-robin` (synchronous), `random --seed S`, `favor0`/`favor1`
(delay the other agent), or an explicit `--schedule` of agent ids. A schedule
or step budget that ends early is reported as **incomplete** (exit code 2),
never as solved. Run files use format `ring-bhs-divide-run`, version 1, and
include the full event trace; replay re-executes every action in Rust and
rejects files whose recorded outcome or move counts differ.

## Limitations

- Asynchrony is modelled by interleaving atomic actions. This covers every
  order in which agents' whiteboard accesses and arrivals can occur. It does
  not model an agent "inside" a link as a separate observable state, which
  agents cannot observe anyway.
- IDs and directions are fixed (A1 clockwise). The paper derives them from
  whiteboard access order at home; that preamble is not simulated.
- The `Found` note is an explicit-termination detail the paper leaves
  implicit. It adds no moves, since the partner already heads for that node.
- Only the co-located two-agent algorithm is implemented. OptTime, TradeOff
  and the dispersed-agent algorithms (Pairing, Elimination, Dor) are not.
- Independent of the repository's Byzantine message-fault engines; existing
  run files (`ring-bhs-run` v2) are unchanged.
