//! Algorithm **Divide**: two co-located agents locate a black hole in a ring.
//!
//! Source: S. Dobrev, P. Flocchini, G. Prencipe, N. Santoro, *Mobile Search for
//! a Black Hole in an Anonymous Ring*, Algorithmica 48(1):67–90, 2007 (DISC
//! 2001), Section 2.2 (Cautious Walk) and Section 3.1, Algorithm 1 (Divide).
//!
//! This is a separate model from the repository's synchronous Byzantine
//! message-fault engines:
//!
//! - ring of known size `n`, home base `v0`, exactly one black hole in `1..n`;
//! - two honest agents, both starting at home (co-located). Agent 0 explores
//!   clockwise (port 0, "right"), agent 1 counterclockwise (port 1, "left").
//!   The paper obtains these distinct identities from the order of whiteboard
//!   access at home;
//! - **asynchronous**: an adversarial scheduler repeatedly chooses one enabled
//!   agent, which performs one atomic action (read/write its current
//!   whiteboard, then traverse at most one edge). Delaying an agent forever is
//!   indistinguishable, to the other agent, from that agent being destroyed;
//! - every node has a whiteboard holding its two port states (`unexplored`,
//!   `active`, `safe`) and at most one note (a later note overwrites).
//!
//! Agents decide with [`decide`], a pure function of the agent's own memory and
//! the whiteboard of its current node. The black-hole location is read only by
//! the simulator, to destroy an agent arriving there and to check results.
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use wasm_bindgen::prelude::*;

pub const MIN_NODES: usize = 3;
/// Interactive and CLI limit; the exhaustive checker has its own lower limit.
pub const MAX_NODES: usize = 200;
pub const MAX_VERIFY_NODES: usize = 24;
pub const RUN_FORMAT: &str = "ring-bhs-divide-run";
pub const RUN_VERSION: u32 = 1;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct DivideConfig {
    pub nodes: usize,
    pub black_hole: usize,
}
impl DivideConfig {
    pub fn validate(&self) -> Result<(), String> {
        if !(MIN_NODES..=MAX_NODES).contains(&self.nodes) {
            return Err(format!("Divide supports {MIN_NODES}–{MAX_NODES} nodes."));
        }
        if self.black_hole == 0 || self.black_hole >= self.nodes {
            return Err("The black hole must be a node other than home v0.".into());
        }
        Ok(())
    }
}

/// Port classification of Section 2.2.
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum Port {
    /// No agent has moved across this port.
    Unexplored,
    /// An agent departed through it, but no agent has arrived through it.
    Active,
    /// An agent arrived through it.
    Safe,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq, Hash)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Note {
    /// Step 4: the two areas of the next round and the new round number.
    Assign {
        stage: usize,
        right_target: usize,
        left_target: usize,
    },
    /// Left where the survivor identified the hole, so that a surviving
    /// partner that later reaches this node also learns it (explicit
    /// termination, as the problem statement of Section 2.1 requires).
    Found { hole: usize },
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq, Hash)]
pub struct Board {
    /// `ports[0]` leads clockwise to `v+1`; `ports[1]` counterclockwise to `v-1`.
    pub ports: [Port; 2],
    pub note: Option<Note>,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// Explore the assigned area in the own direction (Step 2), cautiously.
    Explore,
    /// Cautious-walk Rule 1: just reached a new node, go straight back.
    ProbeReturn,
    /// Step 3: own area finished; cross the explored area, following safe
    /// ports towards the partner's side, until no safe port continues.
    Travel,
    /// The agent knows where the black hole is and has terminated.
    Done,
}

/// Everything an agent remembers: O(log n) bits, as in the paper.
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq, Hash)]
pub struct Memory {
    pub id: usize,
    /// Port this agent explores through: 0 (clockwise) or 1 (counterclockwise).
    pub port: usize,
    /// Position, known by counting moves from home in the oriented ring.
    pub node: usize,
    pub stage: usize,
    /// Far end of the assigned area, in the agent's own direction.
    pub target: usize,
    pub mode: Mode,
    pub known_hole: Option<usize>,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Event {
    /// Cautious walk: `from`'s port is marked active and the agent departs.
    Probe {
        from: usize,
        to: usize,
    },
    /// Cautious walk Rule 1: back through the port, which becomes safe.
    ProbeReturn {
        from: usize,
        to: usize,
    },
    /// Move through an already safe port.
    Advance {
        from: usize,
        to: usize,
    },
    Travel {
        from: usize,
        to: usize,
    },
    AreaComplete {
        target: usize,
    },
    /// Step 4 at the partner's frontier node `at`.
    Assign {
        at: usize,
        stage: usize,
        unexplored_first: usize,
        unexplored_size: usize,
        right_target: usize,
        left_target: usize,
    },
    /// Step 6: the partner reads the newer assignment.
    Adopt {
        at: usize,
        stage: usize,
        target: usize,
    },
    /// |U| = 1: the only unexplored node is the black hole.
    Identify {
        at: usize,
        hole: usize,
    },
    LearnFound {
        at: usize,
        hole: usize,
    },
    /// Rule 2: the only way on is an active port, so the agent does not leave.
    Wait {
        at: usize,
    },
    /// Simulator observation; no agent receives it.
    Destroyed {
        at: usize,
    },
}

/// Result of one atomic action, computed by [`decide`].
#[derive(Clone, Debug)]
pub struct Act {
    pub memory: Memory,
    /// New whiteboard at the agent's current node, if it writes.
    pub write: Option<Board>,
    /// Port to traverse after the read/write, if it moves.
    pub port: Option<usize>,
    pub events: Vec<Event>,
}

fn next(node: usize, port: usize, n: usize) -> usize {
    if port == 0 {
        (node + 1) % n
    } else {
        (node + n - 1) % n
    }
}
fn opposite(port: usize) -> usize {
    1 - port
}

/// Step 1 / Step 4: split the unexplored path between the right frontier `r`
/// and the left frontier `l` (exclusive). The clockwise part, adjacent to `r`,
/// receives the larger half. Returns (size, right_target, left_target).
pub fn split(r: usize, l: usize, n: usize) -> (usize, usize, usize) {
    let size = (l + n - r - 1) % n;
    let right = size.div_ceil(2);
    let right_target = (r + right) % n;
    (size, right_target, (right_target + 1) % n)
}

/// The protocol. Reads only the agent's own memory and the local whiteboard.
pub fn decide(memory: &Memory, board: &Board, n: usize) -> Act {
    let mut m = *memory;
    let mut write: Option<Board> = None;
    let mut events = vec![];
    let here = m.node;
    if m.mode == Mode::Done {
        return Act {
            memory: m,
            write,
            port: None,
            events,
        };
    }
    if let Some(Note::Found { hole }) = board.note {
        m.mode = Mode::Done;
        m.known_hole = Some(hole);
        events.push(Event::LearnFound { at: here, hole });
        return Act {
            memory: m,
            write,
            port: None,
            events,
        };
    }
    if m.mode == Mode::ProbeReturn {
        let port = opposite(m.port);
        m.node = next(here, port, n);
        m.mode = Mode::Explore;
        events.push(Event::ProbeReturn {
            from: here,
            to: m.node,
        });
        return Act {
            memory: m,
            write,
            port: Some(port),
            events,
        };
    }
    // Step 6: a newer round assigned by the partner, read at this node.
    if m.mode == Mode::Explore {
        if let Some(Note::Assign {
            stage,
            right_target,
            left_target,
        }) = board.note
        {
            if stage > m.stage {
                m.stage = stage;
                m.target = if m.port == 0 {
                    right_target
                } else {
                    left_target
                };
                events.push(Event::Adopt {
                    at: here,
                    stage,
                    target: m.target,
                });
            }
        }
        if here == m.target {
            m.mode = Mode::Travel;
            events.push(Event::AreaComplete { target: m.target });
        }
    }
    if m.mode == Mode::Travel {
        let back = opposite(m.port);
        if board.ports[back] == Port::Safe {
            m.node = next(here, back, n);
            events.push(Event::Travel {
                from: here,
                to: m.node,
            });
            return Act {
                memory: m,
                write,
                port: Some(back),
                events,
            };
        }
        // Step 4: `here` has no safe port towards the partner.
        let (r, l) = if m.port == 0 {
            (m.target, here)
        } else {
            (here, m.target)
        };
        let (size, right_target, left_target) = split(r, l, n);
        let mut b = board.clone();
        if size <= 1 {
            // size 0 cannot occur: the hole is never explored (checked by tests).
            let hole = (r + 1) % n;
            b.note = Some(Note::Found { hole });
            m.mode = Mode::Done;
            m.known_hole = Some(hole);
            events.push(Event::Identify { at: here, hole });
            return Act {
                memory: m,
                write: Some(b),
                port: None,
                events,
            };
        }
        m.stage += 1;
        b.note = Some(Note::Assign {
            stage: m.stage,
            right_target,
            left_target,
        });
        m.target = if m.port == 0 {
            right_target
        } else {
            left_target
        };
        m.mode = Mode::Explore;
        events.push(Event::Assign {
            at: here,
            stage: m.stage,
            unexplored_first: (r + 1) % n,
            unexplored_size: size,
            right_target,
            left_target,
        });
        write = Some(b);
    }
    // Explore (Step 2 / Step 5), with cautious walk.
    let current = write.as_ref().unwrap_or(board);
    match current.ports[m.port] {
        Port::Safe => {
            let to = next(here, m.port, n);
            events.push(Event::Advance { from: here, to });
            m.node = to;
            Act {
                memory: m,
                write,
                port: Some(m.port),
                events,
            }
        }
        Port::Unexplored => {
            let mut b = current.clone();
            b.ports[m.port] = Port::Active;
            let to = next(here, m.port, n);
            events.push(Event::Probe { from: here, to });
            m.node = to;
            m.mode = Mode::ProbeReturn;
            Act {
                memory: m,
                write: Some(b),
                port: Some(m.port),
                events,
            }
        }
        Port::Active => {
            events.push(Event::Wait { at: here });
            Act {
                memory: m,
                write,
                port: None,
                events,
            }
        }
    }
}

/// The hashed global state used by the exhaustive checker.
#[derive(Clone, Debug, Serialize, PartialEq, Eq, Hash)]
pub struct Core {
    pub agents: [Memory; 2],
    pub alive: [bool; 2],
    pub boards: Vec<Board>,
}
impl Core {
    pub fn new(n: usize) -> Self {
        let (_, right_target, left_target) = split(0, 0, n);
        let agent = |id: usize| Memory {
            id,
            port: id,
            node: 0,
            stage: 1,
            target: if id == 0 { right_target } else { left_target },
            mode: Mode::Explore,
            known_hole: None,
        };
        Self {
            agents: [agent(0), agent(1)],
            alive: [true, true],
            boards: vec![
                Board {
                    ports: [Port::Unexplored; 2],
                    note: None
                };
                n
            ],
        }
    }
    pub fn enabled(&self) -> Vec<usize> {
        (0..2)
            .filter(|&a| self.alive[a] && self.agents[a].mode != Mode::Done)
            .collect()
    }
    /// One atomic action of `agent`. Returns the events and whether it moved.
    pub fn act(&mut self, agent: usize, hole: usize) -> Result<(Vec<Event>, bool), String> {
        if agent > 1 || !self.enabled().contains(&agent) {
            return Err(format!("Agent {agent} is not enabled."));
        }
        let n = self.boards.len();
        let here = self.agents[agent].node;
        let mut act = decide(&self.agents[agent], &self.boards[here], n);
        if let Some(b) = act.write.take() {
            self.boards[here] = b;
        }
        self.agents[agent] = act.memory;
        let Some(port) = act.port else {
            return Ok((act.events, false));
        };
        let to = act.memory.node;
        if to == hole {
            self.alive[agent] = false;
            act.events.push(Event::Destroyed { at: to });
        } else {
            // Arrival: the port the agent arrived through becomes safe.
            self.boards[to].ports[opposite(port)] = Port::Safe;
        }
        Ok((act.events, true))
    }
    /// Observer view: nodes some surviving record shows as visited.
    pub fn explored(&self) -> Vec<bool> {
        let n = self.boards.len();
        (0..n)
            .map(|v| v == 0 || self.boards[v].ports.contains(&Port::Safe))
            .collect()
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Step {
    pub step: usize,
    pub agent: usize,
    pub moved: bool,
    pub events: Vec<Event>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Running,
    /// Every surviving agent terminated knowing the correct hole.
    Solved,
    Failed,
}

#[derive(Clone, Debug)]
pub struct DivideSim {
    pub config: DivideConfig,
    pub core: Core,
    pub schedule: Vec<usize>,
    pub trace: Vec<Step>,
    pub moves: [usize; 2],
}
impl DivideSim {
    pub fn new(config: DivideConfig) -> Result<Self, String> {
        config.validate()?;
        Ok(Self {
            core: Core::new(config.nodes),
            config,
            schedule: vec![],
            trace: vec![],
            moves: [0, 0],
        })
    }
    pub fn step(&mut self, agent: usize) -> Result<&Step, String> {
        let (events, moved) = self.core.act(agent, self.config.black_hole)?;
        if moved {
            self.moves[agent] += 1;
        }
        self.schedule.push(agent);
        self.trace.push(Step {
            step: self.trace.len() + 1,
            agent,
            moved,
            events,
        });
        Ok(self.trace.last().unwrap())
    }
    pub fn finished(&self) -> bool {
        self.core.enabled().is_empty()
    }
    pub fn outcome(&self) -> Outcome {
        if !self.finished() {
            return Outcome::Running;
        }
        let h = self.config.black_hole;
        let survivors: Vec<_> = (0..2).filter(|&a| self.core.alive[a]).collect();
        if !survivors.is_empty()
            && survivors
                .iter()
                .all(|&a| self.core.agents[a].known_hole == Some(h))
        {
            Outcome::Solved
        } else {
            Outcome::Failed
        }
    }
    /// Run with a policy until finished or `max_steps` actions.
    pub fn run(&mut self, policy: &Policy, max_steps: usize) -> Result<(), String> {
        let mut rng = match policy {
            Policy::Random(seed) => *seed | 1,
            _ => 1,
        };
        while !self.finished() {
            if self.trace.len() >= max_steps {
                return Err(format!(
                    "Stopped after the {max_steps}-step budget; run incomplete."
                ));
            }
            let enabled = self.core.enabled();
            let agent = match policy {
                Policy::RoundRobin => {
                    let last = self.schedule.last().copied().unwrap_or(1);
                    *enabled.iter().find(|&&a| a != last).unwrap_or(&enabled[0])
                }
                Policy::Random(_) => {
                    rng ^= rng << 13;
                    rng ^= rng >> 7;
                    rng ^= rng << 17;
                    enabled[(rng % enabled.len() as u64) as usize]
                }
                Policy::Script(list) => {
                    let i = self.schedule.len();
                    match list.get(i) {
                        Some(&a) => a,
                        None => {
                            return Err(format!(
                                "Schedule ended after {i} actions; run incomplete."
                            ))
                        }
                    }
                }
                Policy::Favor(a) => {
                    if enabled.contains(a) {
                        *a
                    } else {
                        enabled[0]
                    }
                }
            };
            self.step(agent)?;
        }
        Ok(())
    }
    pub fn snapshot(&self) -> serde_json::Value {
        let s = &self.core;
        let latest = s
            .boards
            .iter()
            .filter_map(|b| match b.note {
                Some(Note::Assign {
                    stage,
                    right_target,
                    left_target,
                }) => Some((stage, right_target, left_target)),
                _ => None,
            })
            .max();
        serde_json::json!({
            "model": "divide",
            "config": self.config,
            "steps": self.trace.len(),
            "moves": self.moves,
            "total_moves": self.moves[0] + self.moves[1],
            "agents": (0..2).map(|a| serde_json::json!({
                "memory": s.agents[a], "alive": s.alive[a], "enabled": s.enabled().contains(&a),
            })).collect::<Vec<_>>(),
            "boards": s.boards,
            "explored": s.explored(),
            "latest_assignment": latest.map(|(stage, r, l)| serde_json::json!({"stage": stage, "right_target": r, "left_target": l})),
            "enabled": s.enabled(),
            "finished": self.finished(),
            "outcome": self.outcome(),
            "last": self.trace.last(),
        })
    }
    pub fn run_file(&self) -> serde_json::Value {
        serde_json::json!({
            "format": RUN_FORMAT,
            "version": RUN_VERSION,
            "config": self.config,
            "schedule": self.schedule,
            "outcome": self.outcome(),
            "moves": self.moves,
            "steps": self.trace.len(),
            "trace": self.trace,
        })
    }
    /// Validate and replay a run file. Recorded outcome/moves must match.
    pub fn replay(text: &str) -> Result<Self, String> {
        #[derive(Deserialize)]
        struct File {
            format: String,
            version: u32,
            config: DivideConfig,
            schedule: Vec<usize>,
            outcome: Option<Outcome>,
            moves: Option<[usize; 2]>,
        }
        let f: File = serde_json::from_str(text).map_err(|e| format!("Invalid run file: {e}"))?;
        if f.format != RUN_FORMAT || f.version != RUN_VERSION {
            return Err(format!("Expected {RUN_FORMAT} version {RUN_VERSION}."));
        }
        if f.schedule.len() > 1_000_000 {
            return Err("Schedules are limited to 1,000,000 actions.".into());
        }
        let mut sim = Self::new(f.config)?;
        for (i, &a) in f.schedule.iter().enumerate() {
            sim.step(a).map_err(|e| format!("Action {}: {e}", i + 1))?;
        }
        if let Some(o) = f.outcome {
            if o != sim.outcome() {
                return Err(format!(
                    "Recorded outcome {o:?} differs from replay {:?}.",
                    sim.outcome()
                ));
            }
        }
        if let Some(m) = f.moves {
            if m != sim.moves {
                return Err(format!(
                    "Recorded moves {m:?} differ from replay {:?}.",
                    sim.moves
                ));
            }
        }
        Ok(sim)
    }
}

#[derive(Clone, Debug)]
pub enum Policy {
    /// Alternate agents: the synchronous (ideal-time) execution.
    RoundRobin,
    Random(u64),
    Script(Vec<usize>),
    /// Always run this agent while it is enabled.
    Favor(usize),
}

/// Exhaustive check over **every** interleaving of atomic actions.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Verification {
    pub nodes: usize,
    pub black_hole: usize,
    pub passed: bool,
    pub states: usize,
    pub terminal_states: usize,
    pub min_moves: usize,
    pub max_moves: usize,
    pub max_steps: usize,
    pub max_stage: usize,
    pub error: Option<String>,
}

/// Explores the reachable state graph of (memories, liveness, whiteboards).
/// Fails on a cycle (a schedule that never terminates), on a Rule-2 wait, on
/// any terminal state where a survivor lacks the correct hole, or if both
/// agents are lost. Moves/steps are maximised over all schedules.
pub fn verify(nodes: usize, black_hole: usize) -> Result<Verification, String> {
    DivideConfig { nodes, black_hole }.validate()?;
    if nodes > MAX_VERIFY_NODES {
        return Err(format!(
            "The exhaustive checker supports at most {MAX_VERIFY_NODES} nodes."
        ));
    }
    // (min_moves, max_moves, max_steps, max_stage) from a state to termination.
    type Cost = (usize, usize, usize, usize);
    struct Search {
        hole: usize,
        memo: HashMap<Core, Cost>,
        stack: HashSet<Core>,
        terminals: usize,
        error: Option<String>,
    }
    fn visit(s: &mut Search, core: Core, depth: usize) -> Cost {
        if let Some(c) = s.memo.get(&core) {
            return *c;
        }
        let stage = core.agents.iter().map(|a| a.stage).max().unwrap();
        let enabled = core.enabled();
        if enabled.is_empty() {
            s.terminals += 1;
            let survivors: Vec<_> = (0..2).filter(|&a| core.alive[a]).collect();
            if survivors.is_empty() {
                s.error.get_or_insert("Both agents were destroyed.".into());
            } else if survivors
                .iter()
                .any(|&a| core.agents[a].known_hole != Some(s.hole))
            {
                s.error.get_or_insert(format!(
                    "A survivor terminated without the correct hole: {:?}",
                    core.agents
                ));
            }
            s.memo.insert(core, (0, 0, 0, stage));
            return (0, 0, 0, stage);
        }
        if depth > 1_000_000 || !s.stack.insert(core.clone()) {
            s.error
                .get_or_insert("A schedule revisits a state: non-termination.".into());
            return (0, 0, 0, stage);
        }
        let mut best = (usize::MAX, 0, 0, stage);
        for a in enabled {
            let mut c = core.clone();
            let (events, moved) = c.act(a, s.hole).expect("enabled agent");
            if events.iter().any(|e| matches!(e, Event::Wait { .. })) {
                s.error
                    .get_or_insert("Cautious-walk Rule 2 forced a wait.".into());
            }
            if c.boards[s.hole].ports.contains(&Port::Safe) {
                s.error
                    .get_or_insert("The black hole was marked safe.".into());
            }
            let sub = visit(s, c, depth + 1);
            let m = moved as usize;
            best.0 = best.0.min(sub.0 + m);
            best.1 = best.1.max(sub.1 + m);
            best.2 = best.2.max(sub.2 + 1);
            best.3 = best.3.max(sub.3);
            if s.error.is_some() {
                break;
            }
        }
        s.stack.remove(&core);
        s.memo.insert(core, best);
        best
    }
    let mut s = Search {
        hole: black_hole,
        memo: HashMap::new(),
        stack: HashSet::new(),
        terminals: 0,
        error: None,
    };
    let (min_moves, max_moves, max_steps, max_stage) = visit(&mut s, Core::new(nodes), 0);
    Ok(Verification {
        nodes,
        black_hole,
        passed: s.error.is_none(),
        states: s.memo.len(),
        terminal_states: s.terminals,
        min_moves,
        max_moves,
        max_steps,
        max_stage,
        error: s.error,
    })
}

/// Wasm interface used by the viewer (`assets/divide.js`).
#[wasm_bindgen]
pub struct DivideEngine {
    sim: DivideSim,
}
#[wasm_bindgen]
impl DivideEngine {
    #[wasm_bindgen(constructor)]
    pub fn new(config: &str) -> Result<DivideEngine, JsValue> {
        let config: DivideConfig = serde_json::from_str(config)
            .map_err(|e| JsValue::from_str(&format!("Invalid configuration: {e}")))?;
        Ok(Self {
            sim: DivideSim::new(config).map_err(|e| JsValue::from_str(&e))?,
        })
    }
    pub fn replay(file: &str) -> Result<DivideEngine, JsValue> {
        Ok(Self {
            sim: DivideSim::replay(file).map_err(|e| JsValue::from_str(&e))?,
        })
    }
    pub fn snapshot(&self) -> String {
        self.sim.snapshot().to_string()
    }
    pub fn step(&mut self, agent: usize) -> Result<String, JsValue> {
        self.sim.step(agent).map_err(|e| JsValue::from_str(&e))?;
        Ok(self.snapshot())
    }
    pub fn export(&self) -> String {
        serde_json::to_string_pretty(&self.sim.run_file()).unwrap()
    }
    pub fn schedule(&self) -> Vec<usize> {
        self.sim.schedule.clone()
    }
}

#[wasm_bindgen]
pub fn verify_divide(nodes: usize, black_hole: usize) -> Result<String, JsValue> {
    verify(nodes, black_hole)
        .map(|r| serde_json::to_string(&r).unwrap())
        .map_err(|e| JsValue::from_str(&e))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sim(n: usize, h: usize) -> DivideSim {
        DivideSim::new(DivideConfig {
            nodes: n,
            black_hole: h,
        })
        .unwrap()
    }
    fn kinds(s: &DivideSim) -> Vec<Event> {
        s.trace.iter().flat_map(|t| t.events.clone()).collect()
    }

    #[test]
    fn initial_split_matches_step_1() {
        // U1 = {1..n-1}: clockwise part {1..ceil((n-1)/2)}, rest counterclockwise.
        assert_eq!(split(0, 0, 8), (7, 4, 5));
        assert_eq!(split(0, 0, 3), (2, 1, 2));
        let c = Core::new(8);
        assert_eq!((c.agents[0].target, c.agents[1].target), (4, 5));
    }

    #[test]
    fn cautious_walk_marks_active_then_safe_and_returns() {
        let mut s = sim(8, 6);
        s.step(0).unwrap();
        assert_eq!(s.core.boards[0].ports[0], Port::Active);
        assert_eq!(s.core.boards[1].ports[1], Port::Safe);
        assert_eq!(s.core.agents[0].node, 1);
        s.step(0).unwrap();
        assert_eq!(s.core.agents[0].node, 0, "Rule 1: return immediately");
        assert_eq!(s.core.boards[0].ports[0], Port::Safe);
        s.step(0).unwrap();
        assert_eq!(
            s.core.agents[0].node, 1,
            "then go back through the now-safe port"
        );
        assert!(matches!(
            s.trace[2].events[0],
            Event::Advance { from: 0, to: 1 }
        ));
    }

    #[test]
    fn only_one_agent_is_lost_and_the_active_port_stays() {
        let mut s = sim(6, 5);
        s.step(1).unwrap(); // counterclockwise probe straight into v5
        assert!(!s.core.alive[1]);
        assert_eq!(s.core.boards[0].ports[1], Port::Active);
        assert_eq!(s.core.boards[5].ports, [Port::Unexplored; 2]);
        s.run(&Policy::Favor(0), 10_000).unwrap();
        assert_eq!(s.outcome(), Outcome::Solved);
        assert_eq!(s.core.agents[0].known_hole, Some(5));
    }

    /// Hand trace in docs/divide.md: n = 6, hole v4, synchronous schedule.
    #[test]
    fn hand_trace_n6_hole4_round_robin() {
        let mut s = sim(6, 4);
        s.run(&Policy::RoundRobin, 10_000).unwrap();
        let ev = kinds(&s);
        // Round 1: A1 explores {1,2,3}; A2 probes v5 then dies probing v4.
        assert!(ev.contains(&Event::Destroyed { at: 4 }));
        assert!(!s.core.alive[1]);
        assert!(ev.contains(&Event::AreaComplete { target: 3 }));
        // A1 crosses v2, v1, v0 to v5, whose counterclockwise port is active.
        assert!(ev.contains(&Event::Identify { at: 5, hole: 4 }));
        assert!(
            !ev.iter().any(|e| matches!(e, Event::Assign { .. })),
            "|U2| = 1: no new round"
        );
        assert_eq!(s.outcome(), Outcome::Solved);
        assert_eq!(s.core.boards[5].note, Some(Note::Found { hole: 4 }));
        assert_eq!(s.moves, [13, 4]);
    }

    /// A slow partner is reassigned at its frontier and continues (Steps 4–6).
    #[test]
    fn delayed_partner_adopts_the_new_round() {
        // n = 10, hole v6: A1's area {1..5} is safe; A2's area {6..9} has the hole.
        let mut s = sim(10, 6);
        // A2 explores v9 only, then stalls (the adversary delays it).
        for _ in 0..3 {
            s.step(1).unwrap();
        }
        assert_eq!(s.core.agents[1].node, 9);
        // A1 finishes {1..5} and travels to v9, where the ccw port is unexplored.
        while !kinds(&s).iter().any(|e| matches!(e, Event::Assign { .. })) {
            s.step(0).unwrap();
        }
        let assign = kinds(&s)
            .into_iter()
            .find(|e| matches!(e, Event::Assign { .. }))
            .unwrap();
        assert_eq!(
            assign,
            Event::Assign {
                at: 9,
                stage: 2,
                unexplored_first: 6,
                unexplored_size: 3,
                right_target: 7,
                left_target: 8
            }
        );
        assert_eq!(s.core.agents[0].target, 7);
        // A2 resumes at v9 and reads the stage-2 message before moving.
        s.step(1).unwrap();
        assert!(s.trace.last().unwrap().events.contains(&Event::Adopt {
            at: 9,
            stage: 2,
            target: 8
        }));
        s.run(&Policy::RoundRobin, 10_000).unwrap();
        assert_eq!(s.outcome(), Outcome::Solved);
        // docs/divide.md, second trace: A1 lost at v6, A2 needs round 3.
        let ev = kinds(&s);
        assert!(ev.contains(&Event::Destroyed { at: 6 }));
        assert!(ev.contains(&Event::Assign {
            at: 5,
            stage: 3,
            unexplored_first: 6,
            unexplored_size: 2,
            right_target: 6,
            left_target: 7
        }));
        assert!(ev.contains(&Event::Identify { at: 5, hole: 6 }));
        assert_eq!((s.moves, s.trace.len()), ([28, 31], 60));
    }

    /// When the survivor identifies the hole first, a delayed partner learns it
    /// from the note at the frontier, so all survivors terminate knowing it.
    #[test]
    fn surviving_partner_learns_the_hole_from_the_note() {
        // n = 3: areas {v1} and {v2}; hole v2. A2 is delayed at home.
        let mut s = sim(3, 2);
        while s.core.agents[0].mode != Mode::Done {
            s.step(0).unwrap();
        }
        // A1 returned to v0, whose ccw port is unexplored: U2 = {v2}, |U2| = 1.
        assert_eq!(s.core.agents[0].known_hole, Some(2));
        assert_eq!(s.core.boards[0].note, Some(Note::Found { hole: 2 }));
        assert_eq!((s.core.alive[1], s.core.agents[1].known_hole), (true, None));
        s.step(1).unwrap();
        assert!(s
            .trace
            .last()
            .unwrap()
            .events
            .contains(&Event::LearnFound { at: 0, hole: 2 }));
        assert_eq!(s.outcome(), Outcome::Solved);
        assert!(s.core.alive.iter().all(|&a| a), "nobody entered the hole");
    }

    #[test]
    fn decisions_never_depend_on_the_hole() {
        // Same schedule prefix, different holes: identical decisions until the
        // first destruction (the only way the hole affects agents).
        for n in 4..=9 {
            for h1 in 1..n {
                for h2 in 1..n {
                    let (mut a, mut b) = (sim(n, h1), sim(n, h2));
                    for i in 0..200 {
                        let ag = i % 2;
                        if !a.core.enabled().contains(&ag) || !b.core.enabled().contains(&ag) {
                            break;
                        }
                        let ea = a.step(ag).unwrap().events.clone();
                        let eb = b.step(ag).unwrap().events.clone();
                        let dead =
                            |e: &Vec<Event>| e.iter().any(|x| matches!(x, Event::Destroyed { .. }));
                        if dead(&ea) || dead(&eb) {
                            break;
                        }
                        assert_eq!(ea, eb, "n={n} h={h1}/{h2} action {i}");
                    }
                }
            }
        }
    }

    #[test]
    fn every_schedule_every_hole_small_rings() {
        for n in 3..=11 {
            for h in 1..n {
                let r = verify(n, h).unwrap();
                assert!(r.passed, "n={n} h={h}: {:?}", r.error);
                assert!(r.terminal_states > 0);
            }
        }
    }

    #[test]
    fn random_schedules_on_larger_rings_solve() {
        for n in [16, 33, 64, 100] {
            for h in [1, n / 3, n / 2, n - 1] {
                for seed in 1..=20 {
                    let mut s = sim(n, h);
                    s.run(&Policy::Random(seed), 2_000_000).unwrap();
                    assert_eq!(s.outcome(), Outcome::Solved, "n={n} h={h} seed={seed}");
                    assert!(s.core.alive.iter().filter(|&&a| a).count() >= 1);
                }
            }
        }
    }

    #[test]
    fn run_file_round_trips_and_rejects_tampering() {
        let mut s = sim(9, 7);
        s.run(&Policy::Random(42), 100_000).unwrap();
        let text = s.run_file().to_string();
        let r = DivideSim::replay(&text).unwrap();
        assert_eq!(r.moves, s.moves);
        assert_eq!(r.outcome(), Outcome::Solved);
        let mut v: serde_json::Value = serde_json::from_str(&text).unwrap();
        v["moves"] = serde_json::json!([0, 0]);
        assert!(DivideSim::replay(&v.to_string()).is_err());
        let mut v: serde_json::Value = serde_json::from_str(&text).unwrap();
        v["schedule"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!(0));
        assert!(DivideSim::replay(&v.to_string())
            .unwrap_err()
            .contains("not enabled"));
    }
}
