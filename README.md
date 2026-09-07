# Ring Lab — Rust/Wasm Black Hole Search

[Open the viewer](https://drdebmath.github.io/BlackHoleSearch/) ·
[Original simulators](https://drdebmath.github.io/BlackHoleSearch/legacy/)

The simulation and action validation run in **Rust compiled to WebAssembly**.
Plain HTML/JavaScript renders the ring, schedules adversarial writes, and
replays the Rust transitions. No HTTP backend service or npm dependency is
needed. Select either algorithm, then **Create new run**.

## Shared model

- An oriented synchronous ring with 3–40 nodes, safe home v0, and exactly one
  always-active black hole. Port 0 is clockwise; port 1 is counterclockwise.
- Five agents, A1–A5, with at most one Byzantine agent. Displayed IDs start at
  1; JSON and Rust IDs start at 0. Every agent initially occupies home.
- Every agent follows its prescribed movements and waits. The black hole
  destroys honest and Byzantine agents alike.
- At an actual writing opportunity, the Byzantine agent either omits its write
  or replaces its prescribed records with a false warning about its current
  port-0 or port-1 neighbor. A true warning is not an allowed false message.
- No forged identities, remote writes, erasure, false safety records, movement
  deviations, or black-hole immunity. Waiting agents receive no artificial
  writing opportunities.
- A round reads/writes at the current node, then moves at most one edge per
  agent. Arrival records appear in the following read/write phase, before
  that agent's next departure. No extra movement round is inserted for writes.
- The graph and trace are observer views. A visited-node mark or remote death
  shown there does not become another agent's knowledge. Certificates travel
  through local records or a physically returning carrier.

## 1,2,2 — the repository's known-size construction

Source: [OPODIS.tex, known-size algorithms and Algorithms 1–3](https://github.com/drdebmath/byzBHS/blob/main/OPODIS.tex),
with the corresponding construction in [algorithms.tex](https://github.com/drdebmath/byzBHS/blob/main/algorithms.tex).
The viewer specializes it to the always-active black hole and message-only
faults requested here; it does not simulate arbitrary gray-hole activation.

| Stage | Movement | Agents waiting at home |
|---|---|---|
| Solo | A1 moves clockwise, one edge per round | A2–A5 |
| Solo interruption | The waiting agents allow the full known n-round epoch deadline | A2–A5 |
| P1 | A2 probes, A2 returns, then A2 and A3 jointly advance | A4–A5 |
| P1 interruption | Its survivor returns along the explored clockwise arc toward home | A4–A5 |
| P2, only if needed | A4 probes, A4 returns, then A4 and A5 jointly advance | Earlier surviving agents |
| Identified | A certificate is physically carried home; survivors patrol the safe path | No search reserve needed |

In this specialization A1's first epoch necessarily encounters the active
black hole. P1 starts in round n+1, not immediately when the observer sees A1
die. Each ordinary pair step uses exactly three movement rounds:

```text
               leader    follower
before probe      u         u
outward round     v         u
return round      u         u
joint advance     v         v
```

If the leader misses the two-round return deadline, its follower does **not**
enter the candidate. It records the interruption and retreats. P2 remains at
home until that stage returns without a usable certificate. If the returning
Byzantine follower suppresses its report, the protocol still activates P2.

**Evidence is two distinct own interrupted trails.** A `missing(A2)` report
written by A3 is never counted as a record written by A2, or as an extra
independent trail. The viewer checks source-side probe departure/return
records. Once a probe is interrupted, an earlier solo departure through the
same candidate supplies its own ID as well: in the always-active,
movement-conforming model, that solo traversal also ends at that candidate.
No black-hole ground truth or Byzantine flag is used to select moves or count
support. False warnings never contribute support.

Omitting A1's trail or a Byzantine leader's own departure can force P2 to
provide the second independent record. A suppressed home report can instead
force P2 to read the already-existing two-ID certificate at the frontier,
without sacrificing another leader. A local certificate does not immediately
inform agents at home. The carrier must return and report there.

With n known, identifying the hole determines its two incident edges. Once
the certificate reaches home, survivors patrol the safe path, reversing at
its endpoints. Play pauses after each full patrol period; Play or Step can
continue indefinitely. This is not the former group-scout/DFS protocol.

## Two forward, one back — all agents

Every agent independently repeats the port sequence **0, 0, 1** from its own
launch round. Agent Ai is released in round `1 + (i - 1) × launch_gap`.

- Gap **0**: simultaneous starts.
- Gap **1** (default): one-round staggering.
- Gap **3**: one complete movement-cycle separation.
- The configurable range is 0–12 rounds.

For one walker, before interruption or certification:

```text
round since launch:  0  1  2  3  4  5  6
clockwise depth:     0  1  2  1  2  3  2
next movement:       F  F  B  F  F  B  F
```

Its records distinguish first-forward departure, second-forward departure,
and completion of the backward return. A later agent can inspect overdue
second-forward returns on the local whiteboard. Two distinct unresolved own
records identify the clockwise candidate; only that reader learns the hole
and switches to safe-path patrol. Byzantine warnings and omitted records do
not acquire signatures or evidence they did not produce.

**This is an all-agent movement experiment, not a complete implementation of
the draft's unknown-size lockstep algorithm.** The earlier
[lockstep description](https://github.com/drdebmath/byzBHS/blob/5968365/unknown_general.tex)
uses triples, closed breaks, regrouping, and additional challenge rules. The
[current draft](https://github.com/drdebmath/byzBHS/blob/main/unknown_general.tex)
explicitly documents unresolved points in that construction. This viewer
makes no claim of the draft's general 3f+4 bound.

The all-agent pattern can destroy every agent, especially with simultaneous
starts or a hole adjacent to home. Those runs terminate as **All agents lost**,
not as a successful search. Changing the launch gap can change whether a
later agent survives long enough to read two overdue backward obligations.

## Adversarial schedules and replay

- **Live mode:** Play pauses only when a living Byzantine agent has a
  prescribed write. The panel shows its node, role, and records being
  replaced. Choose omission, false port 0, or false port 1, then continue.
- **Scheduled mode:** Per-agent defaults and event overrides select writes.
  Defaults that would produce true warnings fall back to omission. Explicit
  invalid overrides pause with an error instead of silently changing action.
- Event numbers count actual writing opportunities. Movement-only waiting
  rounds and patrol rounds do not create extra events.
- Rewind and the timeline replay computed rounds. Choosing another action or
  editing an executed event replaces its later continuation. Explicit future
  overrides remain scheduled; unused ones do not execute.
- Export/import uses `ring-bhs-run`, **version 2**, with the algorithm tag,
  configuration, launch gap, policies, overrides, exact decisions, and cursor.
  Import validates every recorded step through Rust before replacing the run.
  Version-1 files from the previous group-scout algorithm are rejected rather
  than being silently reinterpreted.
- Replays are bounded to 4,000 rounds per file. Export and create a new run
  for additional experiments. No browser storage or external service is used.

## Build, test, and serve

Compiled Wasm and its generated bindings are checked in for GitHub Pages,
which publishes `main` from `/`. Original simulator files remain byte-for-byte
unchanged under `legacy/`, with their own index, scripts, styles, and README.

Prerequisites: Rust with `wasm32-unknown-unknown`, `wasm-bindgen-cli 0.2.100`,
and Node.js 22+ for tests. The CLI version matches the pinned Rust crate.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.100 --locked
npm run build
npm test
npm run serve
# Open http://127.0.0.1:8000/
```

There are no npm packages to install. HTTP is required; `file://` is unsupported.
Rebuild after changing Rust and before testing or publishing it.

Tests cover the n-round release deadline, leader-out/leader-back/pair-forward
positions, inactive reserves, local certificate delivery, suppressed reports,
independent IDs, continued patrol, the per-agent F/F/B sequence, simultaneous
start failures, varied holes and gaps, real-Wasm replay/branching, and run-file
validation. Native tests exhaust small-ring placements and all Byzantine roles.

```text
index.html                 Algorithm controls and viewer
assets/app.js              DOM, SVG, playback
assets/session.js          Wasm adapter, adversarial schedules, replay
assets/wasm/               Compiled Rust and generated bindings
core/src/lib.rs            Both movement protocols and legal action validation
scripts/build.sh           Wasm build
legacy/index.html          Preserved original simulators
```

Research / educational use, consistent with the original project.
