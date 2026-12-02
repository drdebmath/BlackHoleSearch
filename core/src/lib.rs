//! Ring-only engines with one always-active hole and message-only faults.
//! Timed scouts supports general f (proof in PROOF.md). Earlier 1,2,2 and
//! F/F/B modes retain their five-agent, one-fault configurations.
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;
pub mod divide;
pub mod graph_bhs;
mod timed;

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Algorithm {
    #[default]
    OneTwoTwo,
    TwoForwardOneBack,
    TimedScouts,
}
fn default_gap() -> usize {
    1
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub nodes: usize,
    pub black_hole: usize,
    pub agents: usize,
    pub byzantine: Vec<usize>,
    #[serde(default)]
    pub algorithm: Algorithm,
    #[serde(default = "default_gap")]
    pub launch_gap: usize,
    #[serde(default = "default_gap")]
    pub fault_bound: usize,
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
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Agent {
    pub id: usize,
    pub node: usize,
    pub byzantine: bool,
    pub alive: bool,
    pub identified: bool,
    pub role: String,
    pub known_hole: Option<usize>,
    pub evidence: Vec<usize>,
    pub seen: Vec<bool>,
    pub patrol_port: usize,
    pub patrol_moves: usize,
}
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EdgeState {
    Unknown,
    Safe,
    Suspected,
    Dangerous,
}
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Operation {
    TwoForwardOneBack,
    Solo,
    SoloWait,
    PairProbe,
    PairReturn,
    PairAdvance,
    Retreat,
    Handoff,
    Patrol,
    TimedProbe,
    TimedAssess,
}
#[derive(Clone, Debug, Serialize)]
pub struct Message {
    pub round: usize,
    pub event: usize,
    pub epoch: usize,
    pub node: usize,
    pub agent: usize,
    pub kind: String,
    pub port: Option<usize>,
    pub operation: String,
    pub attempt: usize,
    pub support: Vec<usize>,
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
    pub replaces: Vec<String>,
}
#[derive(Clone, Debug, Serialize)]
pub struct RecordedDecision {
    pub event: usize,
    pub round: usize,
    pub node: usize,
    pub agent: usize,
    pub action: Action,
}
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Motion {
    pub agent: usize,
    pub from: usize,
    pub to: usize,
    pub port: usize,
}
#[derive(Clone, Debug, Serialize)]
pub struct Arrival {
    pub port: usize,
    pub operation: String,
    pub attempt: usize,
}
#[derive(Clone, Debug)]
struct Intent {
    agent: usize,
    kind: &'static str,
    port: Option<usize>,
    operation: &'static str,
    attempt: usize,
    support: Vec<usize>,
    text: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Simulation {
    pub config: Config,
    pub round: usize,
    pub event: usize,
    pub operation: Operation,
    pub stage: usize,
    pub base: usize,
    pub pair_released: [Option<usize>; 2],
    pub agents: Vec<Agent>,
    pub edges: Vec<EdgeState>,
    pub visited: Vec<bool>,
    pub board: Vec<Message>,
    pub log: Vec<Log>,
    pub decisions: Vec<RecordedDecision>,
    pub inferred_hole: Option<usize>,
    pub moves: usize,
    pub support: Vec<Vec<usize>>,
    pub patrol_cycles: usize,
    pub demo_complete: bool,
    probe_round: usize,
    returning: Vec<usize>,
    arrivals: Vec<Option<Arrival>>,
    pub depth: usize,
    pub scout: usize,
    pub mission_tick: usize,
}
impl Simulation {
    pub fn new(config: Config) -> Result<Self, String> {
        if !(3..=40).contains(&config.nodes) {
            return Err("Ring size must be between 3 and 40.".into());
        }
        if config.black_hole == 0 || config.black_hole >= config.nodes {
            return Err("Home v0 must be safe; choose another node for the black hole.".into());
        }
        let timed = config.algorithm == Algorithm::TimedScouts;
        if timed
            && (!(1..=12).contains(&config.fault_bound)
                || config.agents != 2 * config.fault_bound + 2
                || config.byzantine.len() > config.fault_bound)
        {
            return Err("Timed scouts needs 2f+2 agents and at most f Byzantine agents. The viewer supports f=1–12; the proof holds for every positive f.".into());
        }
        if config.byzantine.iter().any(|&id| id >= config.agents)
            || config.byzantine.iter().collect::<BTreeSet<_>>().len() != config.byzantine.len()
        {
            return Err("Byzantine IDs must be distinct members of the team.".into());
        }
        if !timed && (config.agents != 5 || config.byzantine.len() > 1 || config.fault_bound != 1) {
            return Err(
                "The 1,2,2 algorithm uses exactly five agents and at most one Byzantine agent."
                    .into(),
            );
        }
        if config.launch_gap > 12 {
            return Err("Launch gap must be between 0 and 12 rounds.".into());
        }
        let ffb = config.algorithm == Algorithm::TwoForwardOneBack;
        let mut seen = vec![false; config.nodes];
        seen[0] = true;
        let roles = [
            "Solo explorer",
            "P1 leader",
            "P1 follower",
            "P2 leader",
            "P2 follower",
        ];
        let agent_count = config.agents;
        let agents = (0..agent_count)
            .map(|id| Agent {
                id,
                node: 0,
                byzantine: config.byzantine.contains(&id),
                alive: true,
                identified: false,
                role: if timed {
                    if id <= config.fault_bound {
                        "Timed scout".into()
                    } else {
                        "Home guard → patroller".into()
                    }
                } else if ffb {
                    "F → F → B walker".into()
                } else {
                    roles[id].into()
                },
                known_hole: None,
                evidence: vec![],
                seen: seen.clone(),
                patrol_port: id % 2,
                patrol_moves: 0,
            })
            .collect();
        let mut s = Self {
            visited: seen,
            support: vec![vec![]; config.nodes],
            edges: vec![EdgeState::Unknown; config.nodes],
            config,
            agents,
            round: 0,
            event: 0,
            operation: if timed {
                Operation::TimedProbe
            } else if ffb {
                Operation::TwoForwardOneBack
            } else {
                Operation::Solo
            },
            stage: 0,
            base: 0,
            pair_released: [None, None],
            board: vec![],
            log: vec![],
            decisions: vec![],
            inferred_hole: None,
            moves: 0,
            patrol_cycles: 0,
            demo_complete: false,
            probe_round: 0,
            returning: vec![],
            arrivals: vec![None; agent_count],
            depth: 1,
            scout: 0,
            mission_tick: 0,
        };
        if timed {
            s.note("system", format!("Known n; fault bound f={}. {} scouts probe one at a time; {} guards stay home. Only a completed-trip receipt at home can establish safety. False warnings are ignored.", s.config.fault_bound, s.config.fault_bound+1, s.config.fault_bound+1));
        } else if ffb {
            s.note("system", format!("Every agent repeats forward, forward, backward. Launch gap: {} round(s). This motion experiment can lose all agents; it has no unconditional search guarantee.", s.config.launch_gap));
        } else {
            s.note("system", "1,2,2: A1 explores alone; P1=(A2,A3) and P2=(A4,A5) wait at home. Ring size n is known.");
        }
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
    fn pair(&self) -> (usize, usize) {
        (2 * self.stage - 1, 2 * self.stage)
    }
    fn present(&self, id: usize, node: usize) -> bool {
        self.agents[id].alive && self.agents[id].node == node
    }
    fn note(&mut self, kind: &str, text: impl Into<String>) {
        self.log.push(Log {
            round: self.round,
            kind: kind.into(),
            text: text.into(),
        });
    }
    fn intent(
        &self,
        agent: usize,
        kind: &'static str,
        port: Option<usize>,
        operation: &'static str,
        support: Vec<usize>,
    ) -> Intent {
        let text = match kind {
            "departure" => format!(
                "departure · {operation} · port {} → v{}",
                port.unwrap(),
                self.neighbor(self.agents[agent].node, port.unwrap())
            ),
            "arrival" => format!("arrival · {operation} · epoch 1"),
            "home" => "home · begin clockwise epoch 1".into(),
            "success" => format!("Own signature for P{} pair-success · epoch 1", self.stage),
            "missing" => format!(
                "missing(A{}) · port 0 → v{}; reporter is A{}, not the missing agent",
                self.pair().0 + 1,
                self.neighbor(self.base, 0),
                agent + 1
            ),
            "certificate" => format!(
                "Two-ID certificate: v{} · own interrupted trails of {}",
                self.agents[agent]
                    .known_hole
                    .unwrap_or_else(|| self.neighbor(self.base, 0)),
                support
                    .iter()
                    .map(|id| format!("A{}", id + 1))
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
            _ => kind.into(),
        };
        Intent {
            agent,
            kind,
            port,
            operation,
            attempt: self.probe_round,
            support,
            text,
        }
    }
    // Only reads this node's actual board. A `missing` report or a false warning
    // never supplies its subject's signature. A probe's source-side return record
    // cancels its departure. The solo trail can be linked to this interruption
    // because the hole is always active and movement cannot deviate.
    fn local_support(&self, node: usize, witnessed_missing: bool) -> Vec<usize> {
        let local: Vec<_> = self.board.iter().filter(|m| m.node == node).collect();
        let probes: Vec<_> = local
            .iter()
            .filter(|m| {
                m.kind == "departure"
                    && m.operation == "probe"
                    && m.port == Some(0)
                    && self.round > m.round
                    && !local.iter().any(|r| {
                        r.agent == m.agent
                            && r.kind == "arrival"
                            && r.operation == "probe_return"
                            && r.attempt == m.attempt
                    })
            })
            .collect();
        let mut ids: BTreeSet<_> = probes.iter().map(|m| m.agent).collect();
        if witnessed_missing || !probes.is_empty() {
            ids.extend(
                local
                    .iter()
                    .filter(|m| {
                        m.agent == 0
                            && m.kind == "departure"
                            && m.operation == "solo"
                            && m.port == Some(0)
                    })
                    .map(|m| m.agent),
            );
        }
        ids.into_iter().collect()
    }
    fn writers(&self) -> Vec<Intent> {
        if self.config.algorithm == Algorithm::TimedScouts {
            return self.timed_writers();
        }
        if self.config.algorithm == Algorithm::TwoForwardOneBack {
            return self.ffb_writers();
        }
        if self.operation == Operation::Patrol {
            return vec![];
        }
        let mut records = vec![];
        for (id, arrival) in self.arrivals.iter().enumerate() {
            if self.agents[id].alive {
                if let Some(arrival) = arrival {
                    let tag = match arrival.operation.as_str() {
                        "solo" => "solo",
                        "probe" => "probe",
                        "probe_return" => "probe_return",
                        "joint" => "joint",
                        _ => "retreat",
                    };
                    let mut record = self.intent(id, "arrival", Some(arrival.port), tag, vec![]);
                    record.attempt = arrival.attempt;
                    records.push(record);
                    if tag == "joint" {
                        records.push(self.intent(id, "success", Some(0), "joint", vec![]));
                    }
                }
            }
        }
        match self.operation {
            Operation::Solo => {
                if self.round == 0 {
                    records.push(self.intent(0, "home", None, "solo", vec![]));
                }
                records.push(self.intent(0, "departure", Some(0), "solo", vec![]));
            }
            Operation::PairProbe => {
                let (leader, follower) = self.pair();
                let support = self.local_support(self.base, false);
                if support.len() >= 2 {
                    for id in [leader, follower] {
                        records.push(self.intent(
                            id,
                            "certificate",
                            Some(0),
                            "evidence",
                            support.clone(),
                        ));
                    }
                } else {
                    if self.base == 0 {
                        for id in [leader, follower] {
                            records.push(self.intent(id, "home", None, "pair", vec![]));
                        }
                    }
                    let mut record = self.intent(leader, "departure", Some(0), "probe", vec![]);
                    record.attempt = self.round + 1;
                    records.push(record);
                }
            }
            Operation::PairReturn => {
                let leader = self.pair().0;
                if self.agents[leader].alive {
                    records.push(self.intent(leader, "departure", Some(1), "probe_return", vec![]));
                }
            }
            Operation::PairAdvance => {
                let (leader, follower) = self.pair();
                if self.present(leader, self.base) {
                    for id in [leader, follower] {
                        records.push(self.intent(id, "departure", Some(0), "joint", vec![]));
                    }
                } else {
                    records.push(self.intent(follower, "missing", Some(0), "report", vec![]));
                    let support = self.local_support(self.base, true);
                    if support.len() >= 2 {
                        records.push(self.intent(
                            follower,
                            "certificate",
                            Some(0),
                            "evidence",
                            support,
                        ));
                    }
                }
            }
            Operation::Retreat => {
                for &id in &self.returning {
                    records.push(self.intent(id, "departure", Some(1), "retreat", vec![]));
                }
            }
            Operation::Handoff => {
                for &id in &self.returning {
                    if self.agents[id].known_hole.is_some() {
                        records.push(self.intent(
                            id,
                            "certificate",
                            None,
                            "home_report",
                            self.agents[id].evidence.clone(),
                        ));
                    }
                }
            }
            Operation::SoloWait
            | Operation::Patrol
            | Operation::TwoForwardOneBack
            | Operation::TimedProbe
            | Operation::TimedAssess => (),
        }
        records
    }
    pub fn pending(&self) -> Vec<Choice> {
        let records = self.writers();
        self.agents
            .iter()
            .filter(|a| a.alive && a.byzantine && records.iter().any(|r| r.agent == a.id))
            .map(|a| {
                let targets = [self.neighbor(a.node, 0), self.neighbor(a.node, 1)];
                let mut allowed = vec![Action::Silence];
                // Omniscient adversary validation, never used by protocol routing.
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
                    replaces: records
                        .iter()
                        .filter(|r| r.agent == a.id)
                        .map(|r| r.kind.into())
                        .collect(),
                }
            })
            .collect()
    }
    pub fn next_moves(&self) -> Vec<Motion> {
        if self.config.algorithm == Algorithm::TimedScouts {
            return self.timed_next_moves();
        }
        if self.config.algorithm == Algorithm::TwoForwardOneBack {
            return self.ffb_next_moves();
        }
        let instructions: Vec<(usize, usize)> = match self.operation {
            Operation::Solo => vec![(0, 0)],
            Operation::PairProbe if self.local_support(self.base, false).len() < 2 => {
                vec![(self.pair().0, 0)]
            }
            Operation::PairReturn if self.agents[self.pair().0].alive => vec![(self.pair().0, 1)],
            Operation::PairAdvance if self.present(self.pair().0, self.base) => {
                vec![(self.pair().0, 0), (self.pair().1, 0)]
            }
            Operation::Retreat => self.returning.iter().map(|&id| (id, 1)).collect(),
            Operation::Patrol => self
                .agents
                .iter()
                .filter(|a| a.alive)
                .map(|a| {
                    let mut port = a.patrol_port;
                    if Some(self.neighbor(a.node, port)) == a.known_hole {
                        port = 1 - port;
                    }
                    (a.id, port)
                })
                .collect(),
            _ => vec![],
        };
        instructions
            .into_iter()
            .map(|(agent, port)| Motion {
                agent,
                from: self.agents[agent].node,
                to: self.neighbor(self.agents[agent].node, port),
                port,
            })
            .collect()
    }
    fn write(&mut self, records: Vec<Intent>, decisions: &[Decision]) {
        let writers: BTreeSet<_> = records.iter().map(|r| r.agent).collect();
        for id in writers {
            let node = self.agents[id].node;
            if self.agents[id].byzantine {
                let action = decisions.iter().find(|d| d.agent == id).unwrap().action;
                self.decisions.push(RecordedDecision {
                    event: self.event,
                    round: self.round,
                    node,
                    agent: id,
                    action,
                });
                if let Some(port) = action.port() {
                    let text = format!(
                        "Port {port} → v{} is a black hole",
                        self.neighbor(node, port)
                    );
                    self.board.push(Message {
                        round: self.round,
                        event: self.event,
                        epoch: 1,
                        node,
                        agent: id,
                        kind: "warning".into(),
                        port: Some(port),
                        operation: "adversary".into(),
                        attempt: 0,
                        support: vec![],
                        text: text.clone(),
                    });
                    self.note("adversary", format!("A{} at v{node}: {text}. This replaces its prescribed records, not its movement.", id + 1));
                } else {
                    self.note("adversary", format!("A{} omits its prescribed write at v{node}; movement remains unchanged.", id + 1));
                }
            } else {
                for r in records.iter().filter(|r| r.agent == id) {
                    self.board.push(Message {
                        round: self.round,
                        event: self.event,
                        epoch: 1,
                        node,
                        agent: id,
                        kind: r.kind.into(),
                        port: r.port,
                        operation: r.operation.into(),
                        attempt: r.attempt,
                        support: r.support.clone(),
                        text: r.text.clone(),
                    });
                }
            }
        }
    }
    fn certify(&mut self, ids: &[usize], support: Vec<usize>) {
        let hole = self.neighbor(self.base, 0);
        self.support[hole] = support.clone();
        if support.len() < 2 {
            return;
        }
        self.inferred_hole = Some(hole);
        self.edges[hole] = EdgeState::Dangerous;
        self.edges[self.base] = EdgeState::Dangerous;
        for &id in ids {
            self.agents[id].known_hole = Some(hole);
            self.agents[id].evidence = support.clone();
        }
        self.note("proof", format!("Two distinct own trails ({}) identify v{hole}. Knowledge is local; agents at home have not received it yet.", support.iter().map(|id| format!("A{}", id + 1)).collect::<Vec<_>>().join(", ")));
    }
    fn release_pair(&mut self, stage: usize) {
        self.stage = stage;
        self.base = 0;
        self.operation = Operation::PairProbe;
        self.pair_released[stage - 1] = Some(self.round + 1);
        let (leader, follower) = self.pair();
        self.note(
            "stage",
            format!(
                "Release P{stage}=(A{},A{}) for round {}. Other agents stay at home.",
                leader + 1,
                follower + 1,
                self.round + 1
            ),
        );
    }
    fn begin_retreat(&mut self, ids: Vec<usize>) {
        self.returning = ids;
        self.operation = if self.base == 0 {
            Operation::Handoff
        } else {
            Operation::Retreat
        };
        self.note(
            "stage",
            format!(
                "{} returns toward home; the next pair remains inactive.",
                self.returning
                    .iter()
                    .map(|id| format!("A{}", id + 1))
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
        );
    }
    fn inspect_warnings(&mut self, ids: &[usize]) {
        let mut exposed = BTreeSet::new();
        for &id in ids {
            let a = &self.agents[id];
            for m in self
                .board
                .iter()
                .filter(|m| m.node == a.node && m.kind == "warning")
            {
                if a.seen[self.neighbor(m.node, m.port.unwrap())] {
                    exposed.insert(m.agent);
                }
            }
        }
        for id in exposed {
            if !self.agents[id].identified {
                self.agents[id].identified = true;
                self.note("proof", format!("A{}'s warning contradicts a node visited by its reader. A warning is not an independent interrupted trail.", id + 1));
            }
        }
    }
    pub fn step(&mut self, decisions: Vec<Decision>) -> Result<(), String> {
        let pending = self.pending();
        let unique: BTreeSet<_> = decisions.iter().map(|d| d.agent).collect();
        if unique.len() != decisions.len()
            || decisions.len() != pending.len()
            || decisions.iter().any(|d| {
                !pending
                    .iter()
                    .any(|p| p.agent == d.agent && p.allowed.contains(&d.action))
            })
        {
            return Err("Provide exactly one legal action for each active Byzantine writer. Waiting agents do not write; true black-hole warnings are not false actions.".into());
        }
        if self.config.algorithm == Algorithm::TwoForwardOneBack {
            return self.step_ffb(decisions);
        }
        if self.config.algorithm == Algorithm::TimedScouts {
            return self.step_timed(decisions);
        }
        let records = self.writers();
        let has_records = !records.is_empty();
        let motions = self.next_moves();
        let old_operation = self.operation;
        // All observations and choices are fixed before this synchronous round's moves.
        let support = if matches!(old_operation, Operation::PairProbe | Operation::PairAdvance) {
            self.local_support(
                self.base,
                old_operation == Operation::PairAdvance && !self.present(self.pair().0, self.base),
            )
        } else {
            vec![]
        };
        self.round += 1;
        self.write(records, &decisions);
        if has_records {
            self.event += 1;
        }
        self.arrivals.fill(None);
        match old_operation {
            Operation::Solo => {
                self.base = self.agents[0].node;
            }
            Operation::SoloWait => {
                self.note(
                    "wait",
                    format!(
                        "P1 and P2 wait at home: round {} of A1's n={} round epoch deadline.",
                        self.round, self.config.nodes
                    ),
                );
            }
            Operation::PairProbe => {
                let (leader, follower) = self.pair();
                self.inspect_warnings(&[leader, follower]);
                if support.len() >= 2 {
                    self.certify(&[leader, follower], support);
                    self.begin_retreat(vec![leader, follower]);
                } else {
                    self.probe_round = self.round;
                    self.note(
                        "probe",
                        format!(
                            "P{}: A{} probes alone; A{} waits at v{}. Other agents remain at home.",
                            self.stage,
                            leader + 1,
                            follower + 1,
                            self.base
                        ),
                    );
                    self.operation = Operation::PairReturn;
                }
            }
            Operation::PairReturn => {
                let (leader, follower) = self.pair();
                if self.agents[leader].alive {
                    self.inspect_warnings(&[leader]);
                    self.note("probe", format!("P{}: A{} checks earlier records and returns alone; A{} still waits at v{}.", self.stage, leader + 1, follower + 1, self.base));
                } else {
                    self.note(
                        "wait",
                        format!(
                            "A{} has not returned. A{} waits through the prescribed return round.",
                            leader + 1,
                            follower + 1
                        ),
                    );
                }
                self.operation = Operation::PairAdvance;
            }
            Operation::PairAdvance => {
                let (leader, follower) = self.pair();
                if self.present(leader, self.base) {
                    self.note("move", format!("P{}: only A{} and A{} make the joint advance after the leader's return.", self.stage, leader + 1, follower + 1));
                    self.operation = Operation::PairProbe;
                } else {
                    let hole = self.neighbor(self.base, 0);
                    self.support[hole] = support.clone();
                    self.edges[self.base] = EdgeState::Suspected;
                    self.note("interruption", format!("A{} observes A{} missing at the two-round deadline. The missing report does not count as A{}'s own record. Independent support: {}/2.", follower + 1, leader + 1, leader + 1, support.len()));
                    self.certify(&[follower], support);
                    self.begin_retreat(vec![follower]);
                }
            }
            Operation::Retreat => (),
            Operation::Handoff => {
                // Receive certificates only on the home whiteboard, after a carrier physically returns.
                let report = self
                    .board
                    .iter()
                    .rev()
                    .find(|m| {
                        m.node == 0
                            && m.kind == "certificate"
                            && m.operation == "home_report"
                            && m.support.len() >= 2
                    })
                    .cloned();
                if let Some(report) = report {
                    let hole = self.agents[report.agent].known_hole.unwrap();
                    for a in self.agents.iter_mut().filter(|a| a.alive && a.node == 0) {
                        a.known_hole = Some(hole);
                        a.evidence = report.support.clone();
                    }
                    self.operation = Operation::Patrol;
                    self.note("stage", format!("The certificate reaches home. Surviving agents begin perpetual patrol of R minus v{hole}; P2 is used cautiously only if still needed."));
                } else if self.stage == 1 {
                    self.release_pair(2);
                } else {
                    return Err(
                        "No two-ID certificate reached home after P2; protocol invariant failed."
                            .into(),
                    );
                }
            }
            Operation::Patrol => (),
            Operation::TwoForwardOneBack | Operation::TimedProbe | Operation::TimedAssess => {
                unreachable!()
            }
        }
        for motion in motions {
            let id = motion.agent;
            assert!(self.agents[id].alive);
            self.agents[id].node = motion.to;
            self.moves += 1;
            self.note(
                "move",
                format!(
                    "A{}: v{} → v{} through port {}.",
                    id + 1,
                    motion.from,
                    motion.to,
                    motion.port
                ),
            );
            // World physics. No planner or evidence rule consults black_hole.
            if motion.to == self.config.black_hole {
                self.agents[id].alive = false;
                self.note("loss", format!("A{} is destroyed on entry. Waiting agents do not receive a remote death notification.", id + 1));
            } else {
                self.visited[motion.to] = true;
                self.agents[id].seen[motion.to] = true;
                let edge = self.edge(motion.from, motion.port);
                self.edges[edge] = EdgeState::Safe;
                let tag = match old_operation {
                    Operation::Solo => "solo",
                    Operation::PairProbe => "probe",
                    Operation::PairReturn => "probe_return",
                    Operation::PairAdvance => "joint",
                    _ => "retreat",
                };
                if old_operation != Operation::Patrol {
                    self.arrivals[id] = Some(Arrival {
                        port: 1 - motion.port,
                        operation: tag.into(),
                        attempt: self.probe_round,
                    });
                } else {
                    self.agents[id].patrol_port = motion.port;
                    self.agents[id].patrol_moves += 1;
                }
            }
        }
        match old_operation {
            Operation::Solo => {
                self.base = self.agents[0].node;
                if !self.agents[0].alive {
                    self.operation = Operation::SoloWait;
                    self.base = 0;
                }
            }
            Operation::PairAdvance if self.operation == Operation::PairProbe => {
                self.base = self.agents[self.pair().1].node;
            }
            Operation::Retreat => {
                self.base = self.agents[self.returning[0]].node;
                if self.base == 0 {
                    self.operation = Operation::Handoff;
                }
            }
            Operation::Patrol => {
                self.patrol_cycles = self
                    .agents
                    .iter()
                    .filter(|a| a.alive)
                    .map(|a| a.patrol_moves / (2 * (self.config.nodes - 2)))
                    .min()
                    .unwrap();
                if self.patrol_cycles > 0 && !self.demo_complete {
                    self.demo_complete = true;
                    self.note("complete", "Every survivor has completed a safe-path patrol period. The algorithm remains perpetual; Play or Step continues patrolling.");
                }
            }
            _ => (),
        }
        if self.operation == Operation::SoloWait && self.round >= self.config.nodes {
            self.release_pair(1);
        }
        Ok(())
    }
    fn ffb_support(&self, node: usize) -> Vec<usize> {
        let local: Vec<_> = self.board.iter().filter(|m| m.node == node).collect();
        local
            .iter()
            .filter(|m| {
                m.kind == "departure"
                    && m.operation == "forward_2"
                    && self.round >= m.round + 2
                    && !local.iter().any(|back| {
                        back.kind == "back" && back.agent == m.agent && back.attempt == m.attempt
                    })
            })
            .map(|m| m.agent)
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect()
    }
    fn ffb_writers(&self) -> Vec<Intent> {
        let mut records = vec![];
        for a in self.agents.iter().filter(|a| {
            a.alive && a.known_hole.is_none() && self.round >= a.id * self.config.launch_gap
        }) {
            let age = self.round - a.id * self.config.launch_gap;
            if let Some(arrival) = &self.arrivals[a.id] {
                let mut r = self.intent(
                    a.id,
                    if arrival.operation == "ffb_back" {
                        "back"
                    } else {
                        "arrival"
                    },
                    Some(arrival.port),
                    "ffb",
                    vec![],
                );
                r.attempt = arrival.attempt;
                r.text = if r.kind == "back" {
                    "back · completed forward, forward, backward checkpoint".into()
                } else {
                    "arrival · two-forward/one-back walk".into()
                };
                records.push(r);
            }
            let support = self.ffb_support(a.node);
            if support.len() >= 2 {
                let mut r = self.intent(a.id, "certificate", Some(0), "ffb_evidence", support);
                r.text = format!(
                    "v{}: two independent overdue second-forward returns",
                    self.neighbor(a.node, 0)
                );
                records.push(r);
            } else {
                let step = age % 3;
                let tag = ["forward_1", "forward_2", "ffb_back"][step];
                let mut r = self.intent(
                    a.id,
                    "departure",
                    Some(if step == 2 { 1 } else { 0 }),
                    tag,
                    vec![],
                );
                r.attempt = age / 3;
                records.push(r);
            }
        }
        records
    }
    fn ffb_next_moves(&self) -> Vec<Motion> {
        self.agents
            .iter()
            .filter(|a| a.alive && self.round >= a.id * self.config.launch_gap)
            .filter_map(|a| {
                let port = if let Some(hole) = a.known_hole {
                    if self.neighbor(a.node, a.patrol_port) == hole {
                        1 - a.patrol_port
                    } else {
                        a.patrol_port
                    }
                } else if self.ffb_support(a.node).len() >= 2 {
                    return None;
                } else if (self.round - a.id * self.config.launch_gap) % 3 == 2 {
                    1
                } else {
                    0
                };
                Some(Motion {
                    agent: a.id,
                    from: a.node,
                    to: self.neighbor(a.node, port),
                    port,
                })
            })
            .collect()
    }
    fn step_ffb(&mut self, decisions: Vec<Decision>) -> Result<(), String> {
        if self.agents.iter().all(|a| !a.alive) {
            return Err("All agents have been destroyed. Rewind or create a new run.".into());
        }
        let records = self.ffb_writers();
        let has_records = !records.is_empty();
        let motions = self.ffb_next_moves();
        let certificates: Vec<_> = self
            .agents
            .iter()
            .filter(|a| {
                a.alive && a.known_hole.is_none() && self.round >= a.id * self.config.launch_gap
            })
            .filter_map(|a| {
                let ids = self.ffb_support(a.node);
                if ids.len() >= 2 {
                    Some((a.id, a.node, ids))
                } else {
                    None
                }
            })
            .collect();
        self.round += 1;
        self.write(records, &decisions);
        if has_records {
            self.event += 1;
        }
        self.arrivals.fill(None);
        for (id, node, ids) in certificates {
            let hole = self.neighbor(node, 0);
            self.support[hole] = ids.clone();
            self.agents[id].known_hole = Some(hole);
            self.agents[id].evidence = ids;
            self.inferred_hole = Some(hole);
            self.edges[node] = EdgeState::Dangerous;
            self.edges[hole] = EdgeState::Dangerous;
            self.note("proof",format!("A{} reads two independent overdue backward records at v{node}; v{hole} is certified locally. This agent switches to safe-path patrol.",id+1));
        }
        let readers: Vec<_> = self
            .agents
            .iter()
            .filter(|a| a.alive && self.round > a.id * self.config.launch_gap)
            .map(|a| a.id)
            .collect();
        self.inspect_warnings(&readers);
        for motion in motions {
            let id = motion.agent;
            let age = self.round - 1 - id * self.config.launch_gap;
            let patrolling = self.agents[id].known_hole.is_some();
            let label = if patrolling {
                "patrol"
            } else {
                ["forward 1", "forward 2", "backward"][age % 3]
            };
            self.agents[id].node = motion.to;
            self.moves += 1;
            self.note(
                "move",
                format!("A{} · {label}: v{} → v{}.", id + 1, motion.from, motion.to),
            );
            if motion.to == self.config.black_hole {
                self.agents[id].alive = false;
                self.note(
                    "loss",
                    format!(
                        "A{} is destroyed on entry. Other agents learn only from local records.",
                        id + 1
                    ),
                );
            } else {
                self.visited[motion.to] = true;
                self.agents[id].seen[motion.to] = true;
                let edge = self.edge(motion.from, motion.port);
                self.edges[edge] = EdgeState::Safe;
                if patrolling {
                    self.agents[id].patrol_port = motion.port;
                    self.agents[id].patrol_moves += 1;
                } else {
                    self.arrivals[id] = Some(Arrival {
                        port: 1 - motion.port,
                        operation: if age % 3 == 2 {
                            "ffb_back".into()
                        } else {
                            "ffb_forward".into()
                        },
                        attempt: age / 3,
                    });
                }
            }
        }
        if self.agents.iter().all(|a| !a.alive) {
            self.demo_complete = true;
            self.note("complete","All agents were destroyed. The two-forward/one-back motion did not obtain a surviving search certificate.");
        } else {
            self.patrol_cycles = self
                .agents
                .iter()
                .filter(|a| a.alive)
                .map(|a| a.patrol_moves / (2 * (self.config.nodes - 2)))
                .min()
                .unwrap();
            if self.patrol_cycles > 0 && !self.demo_complete {
                self.demo_complete = true;
                self.note("complete","The surviving walkers completed a safe-path patrol period. The motion-only mode does not guarantee survival for every run.");
            }
        }
        Ok(())
    }
    fn snapshot_json(&self) -> String {
        let mut value = serde_json::to_value(self).unwrap();
        value["pending"] = serde_json::to_value(self.pending()).unwrap();
        value["next_moves"] = serde_json::to_value(self.next_moves()).unwrap();
        value["phase"] = serde_json::json!(if self.operation == Operation::Patrol {
            "patrol"
        } else if self.writers().is_empty() {
            "wait"
        } else {
            "write"
        });
        value["active_group"] = serde_json::json!(if self.operation == Operation::Patrol {
            "Safe-path patrol".to_string()
        } else if self.stage == 0 {
            "A1 · solo explorer".to_string()
        } else {
            format!(
                "P{} · A{}, A{}",
                self.stage,
                self.pair().0 + 1,
                self.pair().1 + 1
            )
        });
        if self.config.algorithm == Algorithm::TimedScouts {
            value["receipts"] = serde_json::json!(self.timed_receipts());
            value["search_bound"] =
                serde_json::json!(self.timed_search_bound(self.config.nodes - 1));
            value["active_group"] = serde_json::json!(match self.operation {
                Operation::Patrol => "Guards · safe-path patrol".to_string(),
                Operation::TimedAssess => format!("Home checks v{}", self.depth),
                _ => format!(
                    "A{} · probe v{} · {}/{}",
                    self.scout + 1,
                    self.depth,
                    self.mission_tick,
                    2 * self.depth
                ),
            });
        }
        if self.config.algorithm == Algorithm::TwoForwardOneBack {
            let all_lost = self.agents.iter().all(|a| !a.alive);
            let all_patrol = !all_lost
                && self
                    .agents
                    .iter()
                    .filter(|a| a.alive)
                    .all(|a| a.known_hole.is_some());
            value["phase"] = serde_json::json!(if all_lost {
                "done"
            } else if all_patrol {
                "patrol"
            } else if self.writers().is_empty() {
                "wait"
            } else {
                "write"
            });
            value["active_group"] = serde_json::json!(if all_lost {
                "All agents lost"
            } else if all_patrol {
                "Survivors patrolling"
            } else {
                "All agents · F → F → B"
            });
            for (id, a) in self.agents.iter().enumerate() {
                value["agents"][id]["release_round"] =
                    serde_json::json!(id * self.config.launch_gap + 1);
                value["agents"][id]["walk_step"] = serde_json::json!(if !a.alive {
                    "lost"
                } else if a.known_hole.is_some() {
                    "patrol"
                } else if self.round < id * self.config.launch_gap {
                    "waiting"
                } else {
                    ["forward 1", "forward 2", "backward"]
                        [(self.round - id * self.config.launch_gap) % 3]
                });
            }
        }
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
        Ok(Self {
            simulation: Simulation::new(config).map_err(|e| JsValue::from_str(&e))?,
        })
    }
    pub fn snapshot(&self) -> String {
        self.simulation.snapshot_json()
    }
    pub fn step(&mut self, decisions: &str) -> Result<String, JsValue> {
        self.apply(decisions)?;
        Ok(self.snapshot())
    }
    pub fn apply(&mut self, decisions: &str) -> Result<(), JsValue> {
        let decisions = serde_json::from_str(decisions)
            .map_err(|e| JsValue::from_str(&format!("Invalid decisions: {e}")))?;
        self.simulation
            .step(decisions)
            .map_err(|e| JsValue::from_str(&e))
    }
    /// Batched representative tour; all moves still execute in Rust. The full
    /// decision history is returned so exported tours replay exactly.
    pub fn autoplay(&mut self, rounds: usize) -> Result<String, JsValue> {
        if self.simulation.config.algorithm != Algorithm::TimedScouts || rounds > 2000 {
            return Err(JsValue::from_str(
                "Tour batches require timed scouts and at most 2000 rounds.",
            ));
        }
        let mut transitions = vec![];
        let mut frames = vec![];
        for _ in 0..rounds {
            let s = &self.simulation;
            if s.demo_complete {
                break;
            }
            frames.push(serde_json::json!({"event": s.event, "phase": if s.operation == Operation::Patrol {"patrol"} else if s.writers().is_empty() {"wait"} else {"write"}}));
            let ds: Vec<_> = s
                .pending()
                .iter()
                .map(|p| Decision {
                    agent: p.agent,
                    action: p.allowed[(s.round + p.agent) % p.allowed.len()],
                })
                .collect();
            transitions.push(ds.clone());
            self.simulation
                .step(ds)
                .map_err(|e| JsValue::from_str(&e))?;
        }
        Ok(serde_json::json!({"state":serde_json::from_str::<serde_json::Value>(&self.snapshot()).unwrap(),"transitions":transitions,"frames":frames}).to_string())
    }
}

/// WebAssembly wrapper for the general-graph Black Hole Search engine (`graph_bhs`).
#[wasm_bindgen]
pub struct GraphEngine {
    sim: graph_bhs::GraphBhsSim,
    layout: Vec<[f64; 2]>,
}

#[wasm_bindgen]
impl GraphEngine {
    #[wasm_bindgen(constructor)]
    pub fn new(config_json: &str) -> Result<GraphEngine, JsValue> {
        let cfg: graph_bhs::GraphBhsConfig = serde_json::from_str(config_json)
            .map_err(|e| JsValue::from_str(&format!("Invalid graph BHS config: {e}")))?;
        let sim = graph_bhs::GraphBhsSim::new(cfg).map_err(|e| JsValue::from_str(&e))?;
        let layout = sim.compute_layout();
        Ok(Self { sim, layout })
    }

    pub fn snapshot(&self) -> String {
        self.sim.snapshot_json_with_layout(&self.layout)
    }

    pub fn step_once(&mut self) -> String {
        self.sim.step_once();
        self.sim.snapshot_json_with_layout(&self.layout)
    }

    pub fn step_round(&mut self) -> String {
        self.sim.step_round();
        self.sim.snapshot_json_with_layout(&self.layout)
    }

    pub fn run_steps(&mut self, max_steps: usize) -> String {
        let cap = max_steps.min(5000);
        for _ in 0..cap {
            if self.sim.outcome != graph_bhs::GraphOutcome::Running {
                break;
            }
            self.sim.step_once();
        }
        self.sim.snapshot_json_with_layout(&self.layout)
    }

    pub fn edge_presence(&self, edge: usize, round: usize) -> String {
        serde_json::to_string(&self.sim.edge_presence(edge, round)).expect("serializable booleans")
    }

    pub fn export_run(&self) -> Result<String, JsValue> {
        serde_json::to_string_pretty(&self.sim.run_file())
            .map_err(|e| JsValue::from_str(&format!("Failed to serialize run: {e}")))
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
            algorithm: Algorithm::OneTwoTwo,
            launch_gap: 1,
            fault_bound: 1,
        }
    }
    fn advance(s: &mut Simulation, action: Action) {
        let choices = s
            .pending()
            .iter()
            .map(|p| Decision {
                agent: p.agent,
                action: if p.allowed.contains(&action) {
                    action
                } else {
                    Action::Silence
                },
            })
            .collect();
        s.step(choices).unwrap();
    }
    #[test]
    fn only_solo_moves_until_known_n_deadline() {
        let mut s = Simulation::new(config()).unwrap();
        for r in 1..=8 {
            advance(&mut s, Action::False1);
            assert_eq!(s.round, r);
            assert!(s.agents[1..].iter().all(|a| a.node == 0 && a.alive));
            assert_eq!(s.pair_released[1], None);
            assert_eq!(s.inferred_hole, None);
        }
        assert_eq!(s.pair_released[0], Some(9));
        assert_eq!(s.operation, Operation::PairProbe);
    }
    #[test]
    fn pair_walk_is_leader_out_leader_back_pair_forward() {
        let mut s = Simulation::new(config()).unwrap();
        for _ in 0..8 {
            advance(&mut s, Action::Silence);
        }
        advance(&mut s, Action::Silence);
        assert_eq!((s.agents[1].node, s.agents[2].node), (1, 0));
        advance(&mut s, Action::Silence);
        assert_eq!((s.agents[1].node, s.agents[2].node), (0, 0));
        advance(&mut s, Action::Silence);
        assert_eq!((s.agents[1].node, s.agents[2].node), (1, 1));
        assert_eq!((s.agents[3].node, s.agents[4].node), (0, 0));
    }
    #[test]
    fn waiting_byzantine_has_no_writing_opportunity() {
        let mut c = config();
        c.byzantine = vec![4];
        let mut s = Simulation::new(c).unwrap();
        assert!(s.pending().is_empty());
        assert!(s
            .step(vec![Decision {
                agent: 4,
                action: Action::False0
            }])
            .is_err());
        advance(&mut s, Action::Silence);
        assert!(s.board.iter().all(|m| m.agent == 0));
    }
    #[test]
    fn invalid_false_action_is_atomic() {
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
        assert_eq!(s.snapshot_json(), before);
    }
    #[test]
    fn five_agents_one_fault_only() {
        let mut c = config();
        c.agents = 6;
        assert!(Simulation::new(c).is_err());
        let mut c = config();
        c.byzantine = vec![0, 1];
        assert!(Simulation::new(c).is_err());
    }
    #[test]
    fn no_false_message_or_missing_report_counts_as_an_own_trail() {
        let mut s = Simulation::new(config()).unwrap();
        while !s.demo_complete {
            advance(&mut s, Action::False1);
        }
        assert!(!s.support[4].contains(&0));
        assert_eq!(s.support[4], vec![1, 3]);
        assert!(s
            .board
            .iter()
            .filter(|m| m.agent == 0)
            .all(|m| m.kind == "warning"));
    }
    #[test]
    fn exhaustive_roles_and_hole_locations_follow_stages_and_patrol() {
        for n in 3..=14 {
            for bh in 1..n {
                for fault in 0..=5 {
                    for action in [Action::Silence, Action::False0, Action::False1] {
                        let mut s = Simulation::new(Config {
                            nodes: n,
                            black_hole: bh,
                            agents: 5,
                            algorithm: Algorithm::OneTwoTwo,
                            launch_gap: 1,
                            fault_bound: 1,
                            byzantine: if fault == 5 { vec![] } else { vec![fault] },
                        })
                        .unwrap();
                        while !s.demo_complete {
                            assert!(
                                s.round < 16 * n + 10,
                                "n={n},bh={bh},fault={fault},op={:?}",
                                s.operation
                            );
                            let before = s.clone();
                            advance(&mut s, action);
                            if before.operation != Operation::Patrol {
                                for a in &s.agents {
                                    if before.stage == 0 && a.id > 0 {
                                        assert_eq!(a.node, 0);
                                    }
                                    if before.stage == 1 && a.id >= 3 {
                                        assert_eq!(a.node, 0);
                                    }
                                }
                            }
                            assert!(s.agents.iter().filter(|a| a.alive).all(|a| a.node != bh));
                            if let Some(hole) = s.inferred_hole {
                                assert_eq!(hole, bh);
                                assert!(s.support[hole].len() >= 2);
                            }
                            for (i, e) in s.edges.iter().enumerate() {
                                if *e == EdgeState::Dangerous {
                                    assert!(i == bh || (i + 1) % n == bh);
                                }
                            }
                        }
                        assert_eq!(s.inferred_hole, Some(bh));
                        assert!(s.agents.iter().filter(|a| a.alive && !a.byzantine).count() >= 2);
                        assert!(s.agents.iter().filter(|a| a.alive).all(|a| a
                            .seen
                            .iter()
                            .filter(|v| **v)
                            .count()
                            == n - 1));
                        assert_eq!(
                            s.agents.iter().filter(|a| !a.alive).count(),
                            if fault <= 1 { 3 } else { 2 }
                        );
                        assert_eq!(s.pair_released[1].is_some(), fault <= 2);
                        let losses = s.agents.iter().filter(|a| !a.alive).count();
                        for _ in 0..2 * (n - 2) {
                            advance(&mut s, action);
                        }
                        assert_eq!(s.patrol_cycles, 2);
                        assert_eq!(s.agents.iter().filter(|a| !a.alive).count(), losses);
                    }
                }
            }
        }
    }
}
