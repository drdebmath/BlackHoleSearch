# Ring Lab — Black Hole Search

[Open the ring viewer](https://drdebmath.github.io/BlackHoleSearch/) ·
[Open the original simulators](https://drdebmath.github.io/BlackHoleSearch/legacy/)

An HTML/SVG viewer with a **Rust simulation core compiled to WebAssembly**.
The engine runs entirely in the browser, with no server process or third-party
runtime dependencies. The root page supports **only oriented rings**. The
original two JavaScript simulators, including their topology controls, are
preserved in `legacy/` with their own `index.html`, scripts, styles, and README.

## Model

- A synchronous ring of 3–40 nodes. Home `v0` is safe; there is exactly one
  always-active black hole at another node.
- Local port `0` is clockwise, `(v + 1) mod n`; port `1` is counterclockwise,
  `(v - 1 + n) mod n`. Node labels are visualization identifiers.
- All agents start at home. Select any Byzantine subset of the 3–20 agents,
  leaving at least three honest agents (`k >= f + 3`).
- **Every agent follows the movement, probing, waiting, and scheduling rules.**
  The black hole destroys Byzantine and honest agents alike.
- At each writing opportunity, a living Byzantine agent can only:
  1. omit its write;
  2. write a false warning that its port-0 neighbor is the black hole; or
  3. write a false warning that its port-1 neighbor is the black hole.
- A warning about the actual black-hole neighbor is not false and is rejected.
  The engine also rejects impersonation, duplicate actions, extra fields,
  remote writes, and all other action types. Boards are attributed and
  append-only. Omission creates no board entry.

## Search protocol

This is a cautious-probe protocol designed for the restricted message model;
it is **not an implementation of arbitrary-Byzantine CCP or the seven-agent
gray-hole algorithm**.

The team selects an unexplored port, sends one scout out in one round, allows
one round for its return, and checks its physical presence in the next round.
The scheduler rotates scout IDs without consulting Byzantine membership.
A return establishes safety; a missed return establishes danger because no
agent can deviate from movement and no failure except the black hole destroys
an agent. A missing message alone never establishes danger.

An unverified local warning prioritizes a cautious probe of that port.
Otherwise the protocol prefers port 0. A warning contradicted by a physically
visited safe node exposes its writer, whose later warnings are ignored.
Honest evidence uses actual visits and timed return observations; it never
uses the observer's black-hole location or Byzantine labels as evidence.

The entire surviving team traverses only physically certified safe edges and
backtracks along its exploration stack. It explores both arcs from home,
certifies both black-hole incident edges, and returns home. Exactly two scouts
are lost; `k >= f + 3` therefore leaves an honest survivor. Both edge
certificates are obtained locally by probing, even after the first one has
identified the black-hole node to the observer. No arbitrary-Byzantine
threshold bounds are claimed for this much narrower model.

## Choosing an adversarial run

- **Live control (default):** Play pauses before each Byzantine writing event.
  Choose omission or an enabled false warning for each living Byzantine agent,
  then select **Write & continue**. Ports leading to the real black hole are
  disabled because such a warning would be true.
- **Scheduled control:** Use an omission, port-0, port-1, or alternating
  preset, or choose individual defaults. A default that would produce a true
  warning falls back to omission.
- **Event overrides:** Specify a writing-event number, agent ID, and action.
  Event numbers in the UI start at 1 and count actual writing opportunities,
  independently of movement rounds. Explicit illegal overrides stop for
  correction; only defaults have an omission fallback. Overrides for agents
  already destroyed or for events beyond completion remain unused.
- **Replay / branch:** The slider, back button, and rewind button replay
  computed rounds. Play follows recorded decisions while replaying. Choosing a
  new live action, or editing an already executed event, replaces its later
  execution; explicitly scheduled future overrides remain in the schedule.
- **Export / import:** JSON includes configuration, policies, overrides, exact
  per-round decisions, and the replay cursor. Import validates every recorded
  transition through the Rust engine before replacing the current run. Format
  `ring-bhs-run`, version `1`; events and agent IDs are zero-based in JSON.
- Select a node to read its local whiteboard. The execution trace is an
  omniscient observer log, including omissions and destruction. Hiding the
  black-hole marker affects only the drawing, not the trace or legal choices.

## Build and verify

The compiled Wasm and generated bindings are checked in so GitHub Pages can
serve the site directly from `main` at `/`, without a CI build or service.

Prerequisites: Rust with `wasm32-unknown-unknown`, `wasm-bindgen-cli 0.2.100`,
and Node.js 22+ for the tests. The CLI version must match the pinned Rust crate.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.100 --locked
npm run build
npm test
npm run serve
# Open http://127.0.0.1:8000/
```

There are no npm packages to install. HTTP is required for WebAssembly/module
loading; opening `index.html` using `file://` is unsupported.

Native tests cover small-ring configurations, all black-hole positions,
Byzantine identity rotations, the action restrictions, and physical safety.
Node tests instantiate the **actual compiled Wasm**, verify deterministic
replay, branching, import validation, defaults/overrides, and seeded larger
runs. Rebuild before testing or publishing changes to Rust.

## Layout

```text
index.html               Ring viewer
assets/app.js            DOM, SVG rendering, playback controls
assets/session.js        Rust engine adapter, schedules, replay, run files
assets/style.css         Responsive interface styles
assets/wasm/             Checked-in compiled Rust and generated bindings
core/src/lib.rs          Ring model, legal actions, protocol, native tests
scripts/build.sh         Reproducible Wasm build
tests/                   Wasm integration and static asset tests
legacy/index.html        Original simulator entry point
legacy/js/               Original simulation modules (unchanged)
legacy/css/              Original stylesheet (unchanged)
legacy/README.md          Original simulator documentation
```

Research / educational use, consistent with the original project.
