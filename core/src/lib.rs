use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub nodes: usize,
    pub black_hole: usize,
    pub agents: usize,
    pub byzantine: Vec<usize>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Silence,
    False0,
    False1,
}

impl Action {
    fn port(self) -> Option<usize> {
        match self {
            Self::Silence => None,
            Self::False0 => Some(0),
            Self::False1 => Some(1),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Decision {
    pub agent: usize,
    pub action: Action,
}

#[derive(Clone, Debug, Serialize)]
pub struct Agent {
    pub id: usize,
    pub node: usize,
    pub byzantine: bool,
    pub alive: bool,
    pub identified: bool,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EdgeState {
    Unknown,
    Safe,
    Dangerous,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Write,
    Depart,
    Return,
    Assess,
    Move,
    Backtrack,
    Done,
}

#[derive(Clone, Debug, Serialize)]
pub struct Message {
    pub round: usize,
    pub event: usize,
    pub node: usize,
    pub agent: usize,
    pub kind: String,
    pub port: Option<usize>,
    pub text: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Log {
    pub round: usize,
    pub kind: String,
    pub text: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Choice {
    pub agent: usize,
    pub node: usize,
    pub event: usize,
    pub round: usize,
    pub allowed: Vec<Action>,
    pub targets: [usize; 2],
}

#[derive(Clone, Debug, Serialize)]
pub struct RecordedDecision {
    pub event: usize,
    pub round: usize,
    pub node: usize,
    pub agent: usize,
    pub action: Action,
}

#[derive(Clone, Debug, Serialize)]
pub struct Simulation {
    pub config: Config,
    pub round: usize,
    pub event: usize,
    pub phase: Phase,
    pub base: usize,
    pub agents: Vec<Agent>,
    // Edge i joins i to (i + 1) mod n. These are observations, never ground truth.
    pub edges: Vec<EdgeState>,
    pub visited: Vec<bool>,
    pub board: Vec<Message>,
    pub log: Vec<Log>,
    pub decisions: Vec<RecordedDecision>,
    pub inferred_hole: Option<usize>,
    pub scout: Option<usize>,
    pub target: Option<usize>,
    pub port: Option<usize>,
    pub moves: usize,
    pub result: Option<String>,
    stack: Vec<usize>,
    next_scout: usize,
}

impl Simulation {
    pub fn new(config: Config) -> Result<Self, String> {
        if !(3..=40).contains(&config.nodes) {
            return Err("Ring size must be between 3 and 40.".into());
        }
        if config.black_hole == 0 || config.black_hole >= config.nodes {
            return Err("The black hole must be a ring node other than home (v0).".into());
        }
        let unique: BTreeSet<_> = config.byzantine.iter().copied().collect();
        if unique.len() != config.byzantine.len() || unique.iter().any(|&id| id >= config.agents) {
            return Err("Byzantine IDs must be distinct members of the team.".into());
        }
        if config.agents > 20 || config.agents < config.byzantine.len() + 3 {
            return Err("Use f + 3 to 20 agents: two scouts may be lost, leaving at least one honest survivor.".into());
        }
        let agents = (0..config.agents)
            .map(|id| Agent {
                id,
                node: 0,
                byzantine: unique.contains(&id),
                alive: true,
                identified: false,
            })
            .collect();
        let mut visited = vec![false; config.nodes];
        visited[0] = true;
        let mut s = Self {
            edges: vec![EdgeState::Unknown; config.nodes],
            config,
            agents,
            visited,
            round: 0,
            event: 0,
            phase: Phase::Write,
            base: 0,
            board: vec![],
            log: vec![],
            decisions: vec![],
            inferred_hole: None,
            scout: None,
            target: None,
            port: None,
            moves: 0,
            result: None,
            stack: vec![0],
            next_scout: 0,
        };
        s.note("system", "Team at safe home v0. Every agent follows movement rules; only Byzantine writes can deviate.");
        Ok(s)
    }

    pub fn neighbor(&self, node: usize, port: usize) -> usize {
        if port == 0 {
            (node + 1) % self.config.nodes
        } else {
            (node + self.config.nodes - 1) % self.config.nodes
        }
    }

    fn edge(&self, node: usize, port: usize) -> usize {
        if port == 0 {
            node
        } else {
            self.neighbor(node, 1)
        }
    }

    pub fn pending(&self) -> Vec<Choice> {
        if self.phase != Phase::Write {
            return vec![];
        }
        self.agents
            .iter()
            .filter(|a| a.alive && a.byzantine)
            .map(|a| {
                let targets = [self.neighbor(a.node, 0), self.neighbor(a.node, 1)];
                // Only the omniscient adversary uses ground truth here to enforce FALSE messages.
                let mut allowed = vec![Action::Silence];
                if targets[0] != self.config.black_hole {
                    allowed.push(Action::False0);
                }
                if targets[1] != self.config.black_hole {
                    allowed.push(Action::False1);
                }
                Choice {
                    agent: a.id,
                    node: a.node,
                    event: self.event,
                    round: self.round + 1,
                    allowed,
                    targets,
                }
            })
            .collect()
    }

    fn note(&mut self, kind: &str, text: impl Into<String>) {
        self.log.push(Log {
            round: self.round,
            kind: kind.into(),
            text: text.into(),
        });
    }

    fn mark_false_authors(&mut self) {
        // Proof comes from a physically verified safe neighbor, not from knowing BH placement.
        let ids: BTreeSet<_> = self
            .board
            .iter()
            .filter(|m| m.kind == "warning")
            .filter_map(|m| {
                m.port
                    .filter(|&p| {
                        self.edges[self.edge(m.node, p)] == EdgeState::Safe
                            || self.visited[self.neighbor(m.node, p)]
                    })
                    .map(|_| m.agent)
            })
            .collect();
        for id in ids {
            if !self.agents[id].identified {
                self.agents[id].identified = true;
                self.note("proof", format!("A{id}'s warning contradicts a physically visited safe node. Its future warnings are ignored; movement stays prescribed."));
            }
        }
    }

    pub fn step(&mut self, decisions: Vec<Decision>) -> Result<(), String> {
        if self.phase == Phase::Done {
            return Err("This run is complete. Rewind or create a new run.".into());
        }
        let pending = self.pending();
        let ids: BTreeSet<_> = decisions.iter().map(|d| d.agent).collect();
        if ids.len() != decisions.len()
            || decisions.len() != pending.len()
            || decisions.iter().any(|d| {
                !pending
                    .iter()
                    .any(|p| p.agent == d.agent && p.allowed.contains(&d.action))
            })
        {
            return Err("Provide exactly one legal action for each pending Byzantine writer. A warning about the actual black hole is not a false warning.".into());
        }
        self.round += 1;
        match self.phase {
            Phase::Write => {
                for id in 0..self.agents.len() {
                    if !self.agents[id].alive {
                        continue;
                    }
                    if self.agents[id].byzantine {
                        let d = decisions.iter().find(|d| d.agent == id).unwrap();
                        self.decisions.push(RecordedDecision {
                            event: self.event,
                            round: self.round,
                            node: self.base,
                            agent: id,
                            action: d.action,
                        });
                        if let Some(port) = d.action.port() {
                            let target = self.neighbor(self.base, port);
                            let text = format!("Port {port} → v{target} is a black hole");
                            self.board.push(Message {
                                round: self.round,
                                event: self.event,
                                node: self.base,
                                agent: id,
                                kind: "warning".into(),
                                port: Some(port),
                                text: text.clone(),
                            });
                            self.note(
                                "adversary",
                                format!("A{id} writes at v{}: {text}.", self.base),
                            );
                        } else {
                            // Omission is recorded only in the omniscient event log, never on a whiteboard.
                            self.note(
                                "adversary",
                                format!("A{id} omits its write at v{}.", self.base),
                            );
                        }
                    } else {
                        let mut written = false;
                        for p in 0..2 {
                            let state = self.edges[self.edge(self.base, p)];
                            if state == EdgeState::Unknown {
                                continue;
                            }
                            let kind = if state == EdgeState::Dangerous {
                                "warning"
                            } else {
                                "safe"
                            };
                            let text = format!(
                                "Port {p} → v{}: {}",
                                self.neighbor(self.base, p),
                                if kind == "safe" {
                                    "scout returned / safely traversed"
                                } else {
                                    "black hole; scout missed its fixed return deadline"
                                }
                            );
                            self.board.push(Message {
                                round: self.round,
                                event: self.event,
                                node: self.base,
                                agent: id,
                                kind: kind.into(),
                                port: Some(p),
                                text,
                            });
                            written = true;
                        }
                        if !written {
                            self.board.push(Message {
                                round: self.round,
                                event: self.event,
                                node: self.base,
                                agent: id,
                                kind: "ready".into(),
                                port: None,
                                text: "Ready for a cautious probe".into(),
                            });
                        }
                    }
                }
                self.note(
                    "write",
                    format!(
                        "Writing opportunity {} committed at v{}.",
                        self.event + 1,
                        self.base
                    ),
                );
                self.event += 1;
                self.mark_false_authors();
                self.plan();
            }
            Phase::Depart => {
                let id = self.scout.unwrap();
                let target = self.target.unwrap();
                self.agents[id].node = target;
                self.moves += 1;
                self.note(
                    "move",
                    format!(
                        "A{id} probes v{target}; the other agents wait at v{}.",
                        self.base
                    ),
                );
                // World physics is the only movement transition allowed to consult ground truth.
                if target == self.config.black_hole {
                    self.agents[id].alive = false;
                    self.note("loss", format!("A{id} enters the black hole and is destroyed. The waiting team cannot yet observe the cause."));
                }
                self.phase = Phase::Return;
            }
            Phase::Return => {
                let id = self.scout.unwrap();
                if self.agents[id].alive {
                    self.agents[id].node = self.base;
                    self.moves += 1;
                    self.note(
                        "move",
                        format!("A{id} physically returns to v{} on schedule.", self.base),
                    );
                } else {
                    self.note(
                        "wait",
                        format!("A{id} does not return during its scheduled return round."),
                    );
                }
                self.phase = Phase::Assess;
            }
            Phase::Assess => {
                let id = self.scout.unwrap();
                let edge = self.edge(self.base, self.port.unwrap());
                let target = self.target.unwrap();
                if self.agents[id].alive && self.agents[id].node == self.base {
                    self.edges[edge] = EdgeState::Safe;
                    self.visited[target] = true;
                    self.note(
                        "proof",
                        format!(
                            "Physical return certifies v{target} safe, independently of messages."
                        ),
                    );
                    self.mark_false_authors();
                    self.phase = Phase::Move;
                } else {
                    self.edges[edge] = EdgeState::Dangerous;
                    self.inferred_hole = Some(target);
                    self.note("proof", format!("Missed return certifies port {} → v{target} dangerous: movement cannot deviate and the black hole is always active.", self.port.unwrap()));
                    self.phase = Phase::Write;
                    self.scout = None;
                }
            }
            Phase::Move | Phase::Backtrack => {
                let target = self.target.unwrap();
                let edge = self.edge(self.base, self.port.unwrap());
                if self.edges[edge] != EdgeState::Safe {
                    return Err(
                        "Internal invariant: group movement requires a verified safe edge.".into(),
                    );
                }
                for a in self.agents.iter_mut().filter(|a| a.alive) {
                    a.node = target;
                    self.moves += 1;
                }
                if self.phase == Phase::Move {
                    self.stack.push(target);
                } else {
                    self.stack.pop();
                }
                self.base = target;
                self.scout = None;
                self.note(
                    "move",
                    format!("The surviving team moves along a verified safe edge to v{target}."),
                );
                self.phase = Phase::Write;
            }
            Phase::Done => unreachable!(),
        }
        Ok(())
    }

    fn plan(&mut self) {
        let unknown: Vec<_> = (0..2)
            .filter(|&p| self.edges[self.edge(self.base, p)] == EdgeState::Unknown)
            .collect();
        // Inspect local attributed warnings. An unverified warning prioritizes a probe;
        // it never classifies a node as dangerous. Otherwise prefer port 0.
        let warned = unknown.iter().copied().find(|&p| {
            self.board.iter().any(|m| {
                m.node == self.base
                    && m.kind == "warning"
                    && m.port == Some(p)
                    && !self.agents[m.agent].identified
            })
        });
        if let Some(port) = warned.or_else(|| unknown.first().copied()) {
            let id = (0..self.agents.len())
                .map(|i| (self.next_scout + i) % self.agents.len())
                .find(|&i| self.agents[i].alive)
                .unwrap();
            self.next_scout = (id + 1) % self.agents.len();
            self.scout = Some(id);
            self.port = Some(port);
            self.target = Some(self.neighbor(self.base, port));
            self.phase = Phase::Depart;
            self.note(
                "plan",
                format!(
                    "{} A{id} will check port {port} → v{}.",
                    if warned.is_some() {
                        "An unverified warning requests independent verification."
                    } else {
                        "Select the next unexplored port."
                    },
                    self.target.unwrap()
                ),
            );
        } else if self.stack.len() > 1 {
            let target = self.stack[self.stack.len() - 2];
            self.target = Some(target);
            self.port = Some(if self.neighbor(self.base, 0) == target {
                0
            } else {
                1
            });
            self.phase = Phase::Backtrack;
            self.note(
                "plan",
                format!("Both local ports are classified. Backtrack to v{target}."),
            );
        } else {
            self.phase = Phase::Done;
            self.target = None;
            self.port = None;
            self.result = Some("All safe nodes explored; both black-hole incident edges identified; surviving team home.".into());
            self.note("complete", self.result.clone().unwrap());
        }
    }

    fn snapshot_json(&self) -> String {
        let mut value = serde_json::to_value(self).unwrap();
        value["pending"] = serde_json::to_value(self.pending()).unwrap();
        value.to_string()
    }
}

#[wasm_bindgen]
pub struct Engine {
    simulation: Simulation,
}

#[wasm_bindgen]
impl Engine {
    #[wasm_bindgen(constructor)]
    pub fn new(config: &str) -> Result<Engine, JsValue> {
        let config = serde_json::from_str(config)
            .map_err(|e| JsValue::from_str(&format!("Invalid configuration: {e}")))?;
        let simulation = Simulation::new(config).map_err(|e| JsValue::from_str(&e))?;
        Ok(Self { simulation })
    }
    pub fn snapshot(&self) -> String {
        self.simulation.snapshot_json()
    }
    pub fn step(&mut self, decisions: &str) -> Result<String, JsValue> {
        let decisions = serde_json::from_str(decisions)
            .map_err(|e| JsValue::from_str(&format!("Invalid decisions: {e}")))?;
        self.simulation
            .step(decisions)
            .map_err(|e| JsValue::from_str(&e))?;
        Ok(self.snapshot())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn config() -> Config {
        Config {
            nodes: 8,
            black_hole: 4,
            agents: 5,
            byzantine: vec![0],
        }
    }
    fn actions(s: &Simulation, preferred: Action) -> Vec<Decision> {
        s.pending()
            .iter()
            .map(|p| Decision {
                agent: p.agent,
                action: if p.allowed.contains(&preferred) {
                    preferred
                } else {
                    Action::Silence
                },
            })
            .collect()
    }
    #[test]
    fn validates_boundaries_and_identity() {
        let mut c = config();
        c.black_hole = 0;
        assert!(Simulation::new(c).is_err());
        let mut c = config();
        c.byzantine = vec![0, 0];
        assert!(Simulation::new(c).is_err());
        let mut c = config();
        c.agents = 3;
        assert!(Simulation::new(c).is_err());
    }
    #[test]
    fn rejects_true_claims_extra_actions_and_impersonation_without_mutation() {
        let mut c = config();
        c.black_hole = 1;
        let mut s = Simulation::new(c).unwrap();
        let before = s.snapshot_json();
        assert!(s
            .step(vec![Decision {
                agent: 0,
                action: Action::False0
            }])
            .is_err());
        assert_eq!(before, s.snapshot_json());
        assert!(s
            .step(vec![Decision {
                agent: 1,
                action: Action::Silence
            }])
            .is_err());
        assert!(s.step(vec![]).is_err());
        s.step(actions(&s, Action::Silence)).unwrap();
        assert!(s
            .step(vec![Decision {
                agent: 0,
                action: Action::Silence
            }])
            .is_err());
    }
    #[test]
    fn omitted_messages_leave_no_whiteboard_record() {
        let mut s = Simulation::new(config()).unwrap();
        s.step(actions(&s, Action::Silence)).unwrap();
        assert!(s.board.iter().all(|m| m.agent != 0));
        assert_eq!(s.decisions.len(), 1);
    }
    #[test]
    fn warning_changes_probe_order_without_classifying_an_edge() {
        let mut s = Simulation::new(config()).unwrap();
        s.step(actions(&s, Action::False1)).unwrap();
        assert_eq!(s.target, Some(7));
        assert!(s.edges.iter().all(|e| *e == EdgeState::Unknown));
    }
    #[test]
    fn byzantine_scout_is_destroyed_and_timeout_is_not_premature() {
        let mut c = config();
        c.black_hole = 1;
        let mut s = Simulation::new(c).unwrap();
        s.step(actions(&s, Action::Silence)).unwrap();
        s.step(vec![]).unwrap();
        assert!(!s.agents[0].alive);
        assert_eq!(s.inferred_hole, None);
        s.step(vec![]).unwrap();
        assert_eq!(s.inferred_hole, None);
        s.step(vec![]).unwrap();
        assert_eq!(s.inferred_hole, Some(1));
    }
    #[test]
    fn exhaustive_small_rings_preserve_safety_and_finish() {
        for n in 3..=12 {
            for bh in 1..n {
                for f in 0..=3 {
                    for rotation in 0..f + 3 {
                        for policy in [Action::Silence, Action::False0, Action::False1] {
                            let c = Config {
                                nodes: n,
                                black_hole: bh,
                                agents: f + 3,
                                byzantine: (0..f).map(|i| (i + rotation) % (f + 3)).collect(),
                            };
                            let mut s = Simulation::new(c).unwrap();
                            while s.phase != Phase::Done {
                                assert!(s.round < 15 * n);
                                s.step(actions(&s, policy)).unwrap();
                                for (i, edge) in s.edges.iter().enumerate() {
                                    if *edge == EdgeState::Safe {
                                        assert!(i != bh && (i + 1) % n != bh);
                                    }
                                    if *edge == EdgeState::Dangerous {
                                        assert!(i == bh || (i + 1) % n == bh);
                                    }
                                }
                                assert!(s.agents.iter().filter(|a| a.alive).all(|a| a.node != bh));
                                assert!(s
                                    .agents
                                    .iter()
                                    .filter(|a| a.identified)
                                    .all(|a| a.byzantine));
                            }
                            assert_eq!(s.inferred_hole, Some(bh));
                            assert_eq!(s.visited.iter().filter(|v| **v).count(), n - 1);
                            assert_eq!(
                                s.edges
                                    .iter()
                                    .filter(|e| **e == EdgeState::Dangerous)
                                    .count(),
                                2
                            );
                            assert_eq!(s.agents.iter().filter(|a| !a.alive).count(), 2);
                            assert!(s.agents.iter().any(|a| a.alive && !a.byzantine));
                            assert_eq!(s.base, 0);
                        }
                    }
                }
            }
        }
    }
}
