//! General-graph Black Hole Search (BHS) engine.
//!
//! Pure deterministic port-labelled graph simulator supporting:
//! - Topologies: `ring`, `tree`, `grid`, `complete`, `hypercube`, `arbitrary`
//! - Timing & schedulers: `sync` and `async` (`round-robin`, `random`, `adversarial`)
//! - Initial placements: `rooted`, `dispersed`, `explicit`
//! - Communication / node memory: `whiteboard`, `f2f` (local, zero node memory), `tokens`
//! - Faults & hazards: `crash`, `weak-byzantine`, `strong-byzantine`,
//!   `black` & intermittent `gray` holes, multiple holes, and `black-link` edges
//! - Temporal dynamics: `static`, `1-interval` (1-interval connected), `periodic:K`
//!
//! Honest agent decisions are computed by [`decide_honest`], a pure function of
//! local agent memory, local node view, and public model parameters — strictly
//! blind to the hidden locations of holes and black links.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

pub const GRAPH_RUN_FORMAT: &str = "ring-bhs-graph-run";
pub const GRAPH_RUN_VERSION: u32 = 1;
pub const MAX_GRAPH_NODES: usize = 256;
pub const MAX_GRAPH_STEPS: usize = 200_000;
const MAX_GRAPH_EVENTS: usize = 20_000;
const PRESENCE_HORIZON: usize = 24;

// ---------------------------------------------------------------------------
// Configuration types
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TopologySpec {
    Ring {
        nodes: usize,
    },
    Tree {
        nodes: usize,
        #[serde(default = "default_branching")]
        branching: usize,
    },
    Grid {
        rows: usize,
        cols: usize,
    },
    Complete {
        nodes: usize,
    },
    Hypercube {
        dim: usize,
    },
    Arbitrary {
        nodes: usize,
        edges: Vec<(usize, usize)>,
    },
}

fn default_branching() -> usize {
    2
}

impl TopologySpec {
    pub fn name(&self) -> &'static str {
        match self {
            Self::Ring { .. } => "ring",
            Self::Tree { .. } => "tree",
            Self::Grid { .. } => "grid",
            Self::Complete { .. } => "complete",
            Self::Hypercube { .. } => "hypercube",
            Self::Arbitrary { .. } => "arbitrary",
        }
    }

    pub fn node_count(&self) -> usize {
        match *self {
            Self::Ring { nodes }
            | Self::Tree { nodes, .. }
            | Self::Complete { nodes }
            | Self::Arbitrary { nodes, .. } => nodes,
            Self::Grid { rows, cols } => rows.saturating_mul(cols),
            Self::Hypercube { dim } => 1usize.checked_shl(dim as u32).unwrap_or(0),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Timing {
    Sync,
    #[default]
    Async,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SchedulePolicy {
    #[default]
    RoundRobin,
    Random {
        seed: u64,
    },
    Adversarial,
}

impl SchedulePolicy {
    pub fn label(&self) -> String {
        match self {
            Self::RoundRobin => "round-robin".into(),
            Self::Random { seed } => format!("random:{seed}"),
            Self::Adversarial => "adversarial".into(),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Placement {
    Rooted { home: usize },
    Dispersed,
    Explicit { positions: Vec<usize> },
}

impl Default for Placement {
    fn default() -> Self {
        Self::Rooted { home: 0 }
    }
}

impl Placement {
    pub fn label(&self) -> String {
        match self {
            Self::Rooted { home } => format!("rooted:{home}"),
            Self::Dispersed => "dispersed".into(),
            Self::Explicit { positions } => {
                let s = positions
                    .iter()
                    .map(|p| p.to_string())
                    .collect::<Vec<_>>()
                    .join(",");
                format!("explicit:{s}")
            }
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CommModel {
    #[default]
    Whiteboard,
    /// Face-to-face / local co-located communication only; zero node memory.
    F2f,
    /// Movable pebbles/tokens with per-node/per-port and per-agent counts.
    Tokens,
}

impl CommModel {
    pub fn label(self) -> &'static str {
        match self {
            Self::Whiteboard => "whiteboard",
            Self::F2f => "f2f",
            Self::Tokens => "tokens",
        }
    }

    pub fn node_memory_label(self) -> &'static str {
        match self {
            Self::Whiteboard => "whiteboard",
            Self::F2f => "none",
            Self::Tokens => "tokens",
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum HoleKind {
    #[default]
    Black,
    Gray {
        /// Period of deterministic absorption when `pattern` is `None`.
        period: usize,
        /// Number of active steps per period (`t % period < active_phase`).
        active_phase: usize,
        /// Optional explicit boolean absorption pattern (`true` = active/absorbs).
        pattern: Option<Vec<bool>>,
    },
}

impl HoleKind {
    pub fn label(&self) -> &'static str {
        match self {
            Self::Black => "black",
            Self::Gray { .. } => "gray",
        }
    }

    pub fn is_gray(&self) -> bool {
        matches!(self, Self::Gray { .. })
    }

    /// Returns whether a hole is active (absorbs arriving agents) at `step`.
    pub fn is_active_at(&self, step: usize) -> bool {
        match self {
            Self::Black => true,
            Self::Gray {
                period,
                active_phase,
                pattern,
            } => {
                if let Some(pat) = pattern {
                    if pat.is_empty() {
                        true
                    } else {
                        pat[step % pat.len()]
                    }
                } else {
                    let p = (*period).max(1);
                    (step % p) < (*active_phase).max(1).min(p)
                }
            }
        }
    }

    pub fn period_bound(&self) -> usize {
        match self {
            Self::Black => 1,
            Self::Gray {
                period, pattern, ..
            } => match pattern {
                Some(pat) if !pat.is_empty() => pat.len(),
                _ => (*period).max(1),
            },
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Dynamics {
    #[default]
    Static,
    /// 1-interval connected dynamic graph: at every step `t`, at most one
    /// non-bridge edge is absent, keeping the snapshot connected.
    OneInterval,
    /// Alternate a seeded spanning tree with the full graph, bounding edge delays.
    OneIntervalSeeded { seed: u64 },
    /// Periodic edge schedule: edge `e` is unavailable when `(step + e) % period == 0`.
    Periodic { period: usize },
}

impl Dynamics {
    pub fn label(&self) -> String {
        match self {
            Self::Static => "static".into(),
            Self::OneInterval => "1-interval (rotating single edge)".into(),
            Self::OneIntervalSeeded { seed } => format!("1-interval-seeded:{seed}"),
            Self::Periodic { period } => format!("periodic:{period}"),
        }
    }

    pub fn period_bound(&self) -> usize {
        match *self {
            Self::Static => 1,
            Self::OneInterval | Self::OneIntervalSeeded { .. } => 2,
            Self::Periodic { period } => period.max(2),
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct CrashSpec {
    pub agent: usize,
    pub at_step: usize,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FaultRole {
    #[default]
    Honest,
    Crash {
        at_step: usize,
    },
    WeakByzantine,
    StrongByzantine,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct GraphBhsConfig {
    pub topology: TopologySpec,
    pub agents: usize,
    #[serde(default)]
    pub timing: Timing,
    #[serde(default)]
    pub policy: SchedulePolicy,
    #[serde(default)]
    pub placement: Placement,
    #[serde(default)]
    pub comm: CommModel,
    #[serde(default = "default_tokens_per_agent")]
    pub tokens_per_agent: usize,
    #[serde(default)]
    pub hole_kind: HoleKind,
    #[serde(default)]
    pub holes: Vec<usize>,
    #[serde(default)]
    pub black_links: Vec<(usize, usize)>,
    #[serde(default)]
    pub crash: Vec<CrashSpec>,
    #[serde(default)]
    pub weak_byzantine: Vec<usize>,
    #[serde(default)]
    pub strong_byzantine: Vec<usize>,
    /// Optional explicit Byzantine fault bound known to honest agents.
    /// Defaults to `weak_byzantine.len() + strong_byzantine.len()`.
    #[serde(default)]
    pub fault_bound: Option<usize>,
    #[serde(default)]
    pub dynamics: Dynamics,
}

fn default_tokens_per_agent() -> usize {
    2
}

impl GraphBhsConfig {
    pub fn effective_fault_bound(&self) -> usize {
        self.fault_bound
            .unwrap_or(self.weak_byzantine.len() + self.strong_byzantine.len())
    }
}

// ---------------------------------------------------------------------------
// Port-labelled Graph
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
pub struct PortLink {
    pub neighbor: usize,
    pub reverse_port: usize,
    pub edge_id: usize,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Graph {
    pub nodes: usize,
    pub edges: Vec<(usize, usize)>,
    pub adj: Vec<Vec<PortLink>>,
    /// Indices into `edges` whose removal leaves the graph connected.
    pub non_bridge_edges: Vec<usize>,
    edge_ports: Vec<(usize, usize)>,
}

fn mix_seed(mut z: u64) -> u64 {
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

pub fn canonical_edge(u: usize, v: usize) -> (usize, usize) {
    if u < v {
        (u, v)
    } else {
        (v, u)
    }
}

impl Graph {
    pub fn from_topology(spec: &TopologySpec) -> Result<Self, String> {
        let (nodes, raw_edges): (usize, Vec<(usize, usize)>) = match spec {
            TopologySpec::Ring { nodes } => {
                if *nodes < 3 || *nodes > MAX_GRAPH_NODES {
                    return Err(format!(
                        "ring requires 3..={MAX_GRAPH_NODES} nodes, got {nodes}"
                    ));
                }
                let mut edges = Vec::with_capacity(*nodes);
                for u in 0..*nodes {
                    edges.push((u, (u + 1) % *nodes));
                }
                (*nodes, edges)
            }
            TopologySpec::Tree { nodes, branching } => {
                if *nodes < 2 || *nodes > MAX_GRAPH_NODES {
                    return Err(format!(
                        "tree requires 2..={MAX_GRAPH_NODES} nodes, got {nodes}"
                    ));
                }
                if *branching < 1 {
                    return Err("tree branching factor must be >= 1".into());
                }
                let mut edges = Vec::with_capacity(*nodes - 1);
                for child in 1..*nodes {
                    edges.push(((child - 1) / branching, child));
                }
                (*nodes, edges)
            }
            TopologySpec::Grid { rows, cols } => {
                let nodes = rows
                    .checked_mul(*cols)
                    .ok_or_else(|| "grid dimensions overflow".to_string())?;
                if *rows < 1 || *cols < 1 || !(2..=MAX_GRAPH_NODES).contains(&nodes) {
                    return Err(format!(
                        "grid requires 2..={MAX_GRAPH_NODES} nodes, got {rows}x{cols}"
                    ));
                }
                let mut edges = Vec::new();
                for r in 0..*rows {
                    for c in 0..*cols {
                        let u = r * (*cols) + c;
                        if c + 1 < *cols {
                            edges.push((u, r * (*cols) + c + 1));
                        }
                        if r + 1 < *rows {
                            edges.push((u, (r + 1) * (*cols) + c));
                        }
                    }
                }
                (nodes, edges)
            }
            TopologySpec::Complete { nodes } => {
                if *nodes < 3 || *nodes > MAX_GRAPH_NODES {
                    return Err(format!(
                        "complete graph requires 3..={MAX_GRAPH_NODES} nodes, got {nodes}"
                    ));
                }
                let mut edges = Vec::with_capacity((*nodes) * (*nodes - 1) / 2);
                for u in 0..*nodes {
                    for v in (u + 1)..*nodes {
                        edges.push((u, v));
                    }
                }
                (*nodes, edges)
            }
            TopologySpec::Hypercube { dim } => {
                if *dim < 1 || *dim > 8 {
                    return Err(format!("hypercube dimension must be 1..=8, got {dim}"));
                }
                let nodes = 1usize << *dim;
                let mut edges = Vec::with_capacity(nodes * (*dim) / 2);
                for u in 0..nodes {
                    for bit in 0..*dim {
                        let v = u ^ (1usize << bit);
                        if u < v {
                            edges.push((u, v));
                        }
                    }
                }
                (nodes, edges)
            }
            TopologySpec::Arbitrary { nodes, edges } => {
                if *nodes < 2 || *nodes > MAX_GRAPH_NODES {
                    return Err(format!(
                        "arbitrary graph requires 2..={MAX_GRAPH_NODES} nodes, got {nodes}"
                    ));
                }
                if edges.is_empty() {
                    return Err("arbitrary graph must have at least one edge".into());
                }
                for &(u, v) in edges {
                    if u >= *nodes || v >= *nodes {
                        return Err(format!("edge ({u},{v}) out of bounds for {nodes} nodes"));
                    }
                    if u == v {
                        return Err(format!("self-loop ({u},{u}) is not allowed"));
                    }
                }
                (*nodes, edges.clone())
            }
        };

        Self::build(nodes, raw_edges, matches!(spec, TopologySpec::Ring { .. }))
    }

    fn build(nodes: usize, raw_edges: Vec<(usize, usize)>, is_ring: bool) -> Result<Self, String> {
        let mut uniq = BTreeSet::new();
        for (u, v) in raw_edges {
            if u == v || u >= nodes || v >= nodes {
                return Err(format!("invalid edge ({u},{v}) for {nodes} nodes"));
            }
            uniq.insert(canonical_edge(u, v));
        }
        let edges: Vec<(usize, usize)> = uniq.into_iter().collect();

        let mut raw_adj: Vec<Vec<(usize, usize)>> = vec![Vec::new(); nodes];
        if is_ring {
            let mut edge_lookup: BTreeMap<(usize, usize), usize> = BTreeMap::new();
            for (eid, &(u, v)) in edges.iter().enumerate() {
                edge_lookup.insert((u, v), eid);
            }
            for u in 0..nodes {
                let cw = (u + 1) % nodes;
                let ccw = (u + nodes - 1) % nodes;
                let eid_cw = edge_lookup[&canonical_edge(u, cw)];
                let eid_ccw = edge_lookup[&canonical_edge(u, ccw)];
                raw_adj[u].push((cw, eid_cw));
                raw_adj[u].push((ccw, eid_ccw));
            }
        } else {
            for (eid, &(u, v)) in edges.iter().enumerate() {
                raw_adj[u].push((v, eid));
                raw_adj[v].push((u, eid));
            }
            for list in &mut raw_adj {
                list.sort_by_key(|&(nb, _)| nb);
            }
        }

        let mut edge_ports = vec![(0, 0); edges.len()];
        for (u, ports) in raw_adj.iter().enumerate() {
            for (p, &(v, edge)) in ports.iter().enumerate() {
                if u < v {
                    edge_ports[edge].0 = p;
                } else {
                    edge_ports[edge].1 = p;
                }
            }
        }
        let adj = raw_adj
            .iter()
            .enumerate()
            .map(|(u, ports)| {
                ports
                    .iter()
                    .map(|&(neighbor, edge_id)| {
                        let (lo, hi) = edge_ports[edge_id];
                        PortLink {
                            neighbor,
                            reverse_port: if u < neighbor { hi } else { lo },
                            edge_id,
                        }
                    })
                    .collect()
            })
            .collect();

        let mut g = Self {
            nodes,
            edges,
            adj,
            non_bridge_edges: Vec::new(),
            edge_ports,
        };
        if !g.is_connected_without(None) {
            return Err("graph topology must be connected".into());
        }
        g.non_bridge_edges = g.find_non_bridge_edges();
        Ok(g)
    }

    pub fn degree(&self, u: usize) -> usize {
        self.adj[u].len()
    }

    pub fn is_connected_without(&self, skip_edge: Option<usize>) -> bool {
        if self.nodes == 0 {
            return true;
        }
        let mut seen = vec![false; self.nodes];
        let mut q = VecDeque::new();
        seen[0] = true;
        q.push_back(0);
        let mut count = 1;
        while let Some(u) = q.pop_front() {
            for link in &self.adj[u] {
                if Some(link.edge_id) == skip_edge {
                    continue;
                }
                if !seen[link.neighbor] {
                    seen[link.neighbor] = true;
                    count += 1;
                    q.push_back(link.neighbor);
                }
            }
        }
        count == self.nodes
    }

    fn find_non_bridge_edges(&self) -> Vec<usize> {
        struct Search<'a> {
            graph: &'a Graph,
            visit: Vec<usize>,
            bridges: Vec<bool>,
            time: usize,
        }

        impl Search<'_> {
            fn dfs(&mut self, u: usize, parent: Option<usize>) -> usize {
                self.time += 1;
                self.visit[u] = self.time;
                let mut low = self.time;
                for link in &self.graph.adj[u] {
                    if Some(link.edge_id) == parent {
                        continue;
                    }
                    if self.visit[link.neighbor] == 0 {
                        let child = self.dfs(link.neighbor, Some(link.edge_id));
                        self.bridges[link.edge_id] = child > self.visit[u];
                        low = low.min(child);
                    } else {
                        low = low.min(self.visit[link.neighbor]);
                    }
                }
                low
            }
        }

        let mut search = Search {
            graph: self,
            visit: vec![0; self.nodes],
            bridges: vec![false; self.edges.len()],
            time: 0,
        };
        search.dfs(0, None);
        search
            .bridges
            .iter()
            .enumerate()
            .filter_map(|(edge, &bridge)| (!bridge).then_some(edge))
            .collect()
    }

    fn seeded_spanning_tree(&self, seed: u64) -> Vec<bool> {
        let mut edges: Vec<_> = (0..self.edges.len()).collect();
        edges.sort_unstable_by_key(|&edge| mix_seed(seed.wrapping_add(edge as u64)));
        let mut component: Vec<_> = (0..self.nodes).collect();
        let mut tree = vec![false; self.edges.len()];
        for edge in edges {
            let (u, v) = self.edges[edge];
            let (left, right) = (component[u], component[v]);
            if left != right {
                tree[edge] = true;
                for c in &mut component {
                    if *c == right {
                        *c = left;
                    }
                }
            }
        }
        tree
    }

    pub fn has_edge(&self, u: usize, v: usize) -> bool {
        let e = canonical_edge(u, v);
        self.edges.binary_search(&e).is_ok()
    }

    /// Deterministic temporal edge availability at a logical round.
    pub fn edge_available(&self, edge: usize, round: usize, dynamics: Dynamics) -> bool {
        let tree = match dynamics {
            Dynamics::OneIntervalSeeded { seed } if round.is_multiple_of(2) => {
                self.seeded_spanning_tree(seed)
            }
            _ => Vec::new(),
        };
        self.edge_available_with_tree(edge, round, dynamics, &tree)
    }

    fn edge_available_with_tree(
        &self,
        edge_id: usize,
        round: usize,
        dynamics: Dynamics,
        tree: &[bool],
    ) -> bool {
        match dynamics {
            Dynamics::Static => true,
            Dynamics::OneInterval => {
                if self.non_bridge_edges.is_empty() {
                    true
                } else {
                    let missing = self.non_bridge_edges[round % self.non_bridge_edges.len()];
                    edge_id != missing
                }
            }
            Dynamics::OneIntervalSeeded { .. } => round % 2 == 1 || tree[edge_id],
            Dynamics::Periodic { period } => {
                let p = period.max(2);
                !(round + edge_id).is_multiple_of(p)
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Communication & Agent State
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PortMark {
    Unexplored,
    Active {
        by: usize,
    },
    Safe,
    GrayActive {
        by: usize,
        origin: usize,
        target: Option<usize>,
        at_step: usize,
    },
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BoardNote {
    FoundHoles {
        holes: Vec<usize>,
        by: usize,
    },
    FoundBlackLinks {
        black_links: Vec<(usize, usize)>,
        by: usize,
    },
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Whiteboard {
    pub ports: Vec<PortMark>,
    pub safe_nodes: BTreeSet<usize>,
    pub safe_edges: BTreeSet<(usize, usize)>,
    pub known_degrees: BTreeMap<usize, usize>,
    pub known_port_targets: BTreeMap<(usize, usize), usize>,
    pub note: Option<BoardNote>,
    pub version: usize,
    gray_failed_pairs: BTreeSet<(usize, usize)>,
}

impl Whiteboard {
    fn new(degree: usize) -> Self {
        Self {
            ports: vec![PortMark::Unexplored; degree],
            safe_nodes: BTreeSet::new(),
            safe_edges: BTreeSet::new(),
            known_degrees: BTreeMap::new(),
            known_port_targets: BTreeMap::new(),
            note: None,
            version: 0,
            gray_failed_pairs: BTreeSet::new(),
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AgentMode {
    Explore,
    /// Whiteboard safe-subgraph sweep after finishing a local exploration quota
    /// (generalized Divide sync across arbitrary topologies).
    SyncSafe,
    ProbeReturn {
        return_port: usize,
        from_node: usize,
        probed_port: usize,
        is_gray_probe: bool,
    },
    GrayProbe,
    Done,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DeathCause {
    BlackHole { node: usize },
    GrayHole { node: usize, step: usize },
    BlackLink { from: usize, to: usize },
    Crashed { node: usize, step: usize },
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct AgentState {
    pub id: usize,
    pub role: FaultRole,
    pub node: usize,
    pub alive: bool,
    pub crashed: bool,
    pub death_cause: Option<DeathCause>,
    pub mode: AgentMode,
    pub tokens: usize,
    pub moves: usize,
    /// Nodes personally visited safely by this agent.
    pub own_safe_nodes: BTreeSet<usize>,
    /// Nodes trusted as safe (includes board/F2F merges when fault_bound == 0).
    pub safe_nodes: BTreeSet<usize>,
    /// Safe undirected edges discovered.
    pub safe_edges: BTreeSet<(usize, usize)>,
    /// Directed port map: `(u, port) -> neighbor` for traversed safe edges.
    pub port_targets: BTreeMap<(usize, usize), usize>,
    /// Known degree of each visited/learned safe node.
    pub known_degrees: BTreeMap<usize, usize>,
    /// Local record of ports known safe or active/dangerous.
    pub known_ports: BTreeMap<(usize, usize), PortMark>,
    /// Nodes visited during the current `SyncSafe` sweep.
    pub sync_visited: BTreeSet<usize>,
    /// Prevents infinite resync sweeps when no whiteboard changed.
    pub stale_resync_done: bool,
    /// Remaining new safe nodes to discover before running a `SyncSafe` sweep.
    pub explore_quota: usize,
    /// Gray holes identified by independent failed probe pairs.
    pub suspected_gray: BTreeSet<usize>,
    gray_failed_pairs: BTreeSet<(usize, usize)>,
    /// Port token observation interval (first and most recent local observation).
    token_seen: BTreeMap<(usize, usize), (usize, usize)>,
    /// Cursor for deterministic gray-hole re-probing.
    pub gray_probe_cursor: usize,
    /// Active probes heard at a co-located departure.
    f2f_active_probes: BTreeMap<(usize, usize), WitnessedProbe>,
    /// Deduced holes / black links on termination.
    pub known_holes: Option<Vec<usize>>,
    pub known_black_links: Option<Vec<(usize, usize)>>,
    pub wait_streak: usize,
}

#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
enum MemoryFact {
    Visited(usize),
    Edge((usize, usize)),
    Degree(usize, usize),
    Target((usize, usize), usize),
    Returned((usize, usize)),
    GrayFailure((usize, usize)),
    Answer(Vec<usize>, Vec<(usize, usize)>),
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
struct WitnessedProbe {
    by: usize,
    target: Option<usize>,
    started: usize,
}

impl AgentState {
    fn new(
        id: usize,
        role: FaultRole,
        start_node: usize,
        tokens: usize,
        deg: usize,
        init_quota: usize,
    ) -> Self {
        let mut own_safe_nodes = BTreeSet::new();
        own_safe_nodes.insert(start_node);
        let safe_nodes = own_safe_nodes.clone();
        let mut known_degrees = BTreeMap::new();
        known_degrees.insert(start_node, deg);
        Self {
            id,
            role,
            node: start_node,
            alive: true,
            crashed: false,
            death_cause: None,
            mode: AgentMode::Explore,
            tokens,
            moves: 0,
            own_safe_nodes,
            safe_nodes,
            safe_edges: BTreeSet::new(),
            port_targets: BTreeMap::new(),
            known_degrees,
            known_ports: BTreeMap::new(),
            sync_visited: BTreeSet::new(),
            stale_resync_done: false,
            explore_quota: init_quota.max(1),
            suspected_gray: BTreeSet::new(),
            gray_failed_pairs: BTreeSet::new(),
            token_seen: BTreeMap::new(),
            gray_probe_cursor: 0,
            f2f_active_probes: BTreeMap::new(),
            known_holes: None,
            known_black_links: None,
            wait_streak: 0,
        }
    }

    fn shared_facts(&self) -> impl Iterator<Item = MemoryFact> + '_ {
        let answer = self
            .known_holes
            .as_ref()
            .zip(self.known_black_links.as_ref())
            .map(|(holes, links)| MemoryFact::Answer(holes.clone(), links.clone()));
        self.safe_nodes
            .iter()
            .copied()
            .map(MemoryFact::Visited)
            .chain(self.safe_edges.iter().copied().map(MemoryFact::Edge))
            .chain(
                self.known_degrees
                    .iter()
                    .map(|(&u, &d)| MemoryFact::Degree(u, d)),
            )
            .chain(
                self.port_targets
                    .iter()
                    .map(|(&key, &to)| MemoryFact::Target(key, to)),
            )
            .chain(self.known_ports.iter().filter_map(|(&key, mark)| {
                (*mark == PortMark::Safe).then_some(MemoryFact::Returned(key))
            }))
            .chain(
                self.gray_failed_pairs
                    .iter()
                    .copied()
                    .map(MemoryFact::GrayFailure),
            )
            .chain(answer)
    }

    fn refresh_gray_evidence(&mut self, expected_holes: usize) {
        // Each distinct incident failed pair requires a different gray neighbor
        // if the shared endpoint is normal. There are only expected_holes holes.
        let mut incidents = BTreeMap::new();
        for &(u, v) in &self.gray_failed_pairs {
            for node in [u, v] {
                let count = incidents.entry(node).or_insert(0);
                *count += 1;
                if *count > expected_holes {
                    self.suspected_gray.insert(node);
                }
            }
        }
    }

    pub fn is_honest(&self) -> bool {
        matches!(self.role, FaultRole::Honest | FaultRole::Crash { .. })
    }

    pub fn is_byzantine(&self) -> bool {
        matches!(
            self.role,
            FaultRole::WeakByzantine | FaultRole::StrongByzantine
        )
    }

    pub fn is_enabled(&self) -> bool {
        self.alive && !self.crashed && self.mode != AgentMode::Done
    }

    pub fn effective_safe_nodes(&self, fault_bound: usize) -> &BTreeSet<usize> {
        if fault_bound > 0 {
            &self.own_safe_nodes
        } else {
            &self.safe_nodes
        }
    }
}

// ---------------------------------------------------------------------------
// Blind Decision Interface for Honest Agents
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct PublicParams {
    pub nodes: usize,
    pub total_edges: usize,
    pub total_agents: usize,
    pub expected_holes: usize,
    pub expected_black_links: usize,
    pub hole_kind_is_gray: bool,
    pub gray_period_bound: usize,
    pub comm: CommModel,
    pub timing: Timing,
    pub fault_bound: usize,
    pub temporal_bound: usize,
}

#[derive(Clone, Debug)]
pub struct LocalView {
    pub node: usize,
    pub degree: usize,
    /// Availability of each incident port `0..degree` at the current step.
    pub port_available: Vec<bool>,
    /// Current whiteboard port marks (empty when `comm != Whiteboard`).
    pub board_ports: Vec<PortMark>,
    /// Current whiteboard note (None when `comm != Whiteboard`).
    pub board_note: Option<BoardNote>,
    /// Current per-port token counts (empty when `comm != Tokens`).
    pub port_tokens: Vec<usize>,
    /// Rank of this agent among co-located agents at `node` (0-indexed).
    pub colocated_rank: usize,
    /// Number of co-located agents at `node`.
    pub colocated_count: usize,
    /// Current global step / round counter.
    pub step: usize,
    pub round: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HonestAction {
    /// Terminate having deduced holes and/or black links.
    Terminate {
        holes: Vec<usize>,
        black_links: Vec<(usize, usize)>,
    },
    /// Traverse a port back to `from_node` as part of Cautious Walk `ProbeReturn`.
    ProbeReturn { port: usize },
    /// Cautious-walk probe across an unexplored port.
    Probe { port: usize, is_gray_probe: bool },
    /// Safe traversal along a known-safe port.
    MoveSafe { port: usize },
    /// Blocked on a temporally unavailable edge; wait for edge to reappear.
    TemporalDelay { desired_port: usize },
    /// Switch into gray-hole re-probing mode.
    EnterGrayProbe,
    /// Start a SyncSafe sweep to refresh potentially stale Active port caches.
    StartSync,
    /// Finish SyncSafe sweep and refresh exploration quota.
    FinishSync,
    /// No move currently available (waiting on active port / witness / rendezvous).
    Wait,
}

/// Find the unique simple graph completion consistent with observed adjacency and degrees.
/// With every safe edge accounted for, the actual graph must be among the completions.
fn deduce_black_links(
    nodes: usize,
    total_edges: usize,
    expected_black_links: usize,
    safe_nodes: &BTreeSet<usize>,
    safe_edges: &BTreeSet<(usize, usize)>,
    known_degrees: &BTreeMap<usize, usize>,
) -> Option<Vec<(usize, usize)>> {
    if safe_nodes.len() != nodes
        || safe_edges.len() != total_edges.checked_sub(expected_black_links)?
    {
        return None;
    }
    let mut safe_deg: BTreeMap<usize, usize> = BTreeMap::new();
    for &(u, v) in safe_edges {
        *safe_deg.entry(u).or_insert(0) += 1;
        *safe_deg.entry(v).or_insert(0) += 1;
    }
    let mut deficits: Vec<(usize, usize)> = Vec::new();
    for &u in safe_nodes {
        let deg = *known_degrees.get(&u)?;
        let sdeg = *safe_deg.get(&u).unwrap_or(&0);
        if deg < sdeg {
            return None;
        }
        if deg > sdeg {
            deficits.push((u, deg - sdeg));
        }
    }
    let total_deficit: usize = deficits.iter().map(|&(_, d)| d).sum();
    if total_deficit != 2 * expected_black_links {
        return None;
    }
    let mut stubs: Vec<usize> = Vec::new();
    for &(u, d) in &deficits {
        for _ in 0..d {
            stubs.push(u);
        }
    }
    let mut solutions: Vec<Vec<(usize, usize)>> = Vec::new();
    let mut current: Vec<(usize, usize)> = Vec::new();
    fn backtrack(
        stubs: &[usize],
        used: &mut [bool],
        safe_edges: &BTreeSet<(usize, usize)>,
        current: &mut Vec<(usize, usize)>,
        solutions: &mut Vec<Vec<(usize, usize)>>,
    ) {
        if solutions.len() > 1 {
            return;
        }
        let Some(first) = used.iter().position(|&u| !u) else {
            let mut sol = current.clone();
            sol.sort();
            if !solutions.contains(&sol) {
                solutions.push(sol);
            }
            return;
        };
        used[first] = true;
        let u = stubs[first];
        for second in (first + 1)..stubs.len() {
            if used[second] {
                continue;
            }
            let v = stubs[second];
            if u == v {
                continue;
            }
            let e = canonical_edge(u, v);
            if safe_edges.contains(&e) || current.contains(&e) {
                continue;
            }
            used[second] = true;
            current.push(e);
            backtrack(stubs, used, safe_edges, current, solutions);
            current.pop();
            used[second] = false;
        }
        used[first] = false;
    }
    let mut used = vec![false; stubs.len()];
    backtrack(&stubs, &mut used, safe_edges, &mut current, &mut solutions);
    (solutions.len() == 1).then(|| solutions.remove(0))
}

/// Shortest path in the agent's known safe subgraph from `start` to any vertex in `targets`.
/// Returns the first port to take from `start`.
fn bfs_first_port(
    start: usize,
    targets: &BTreeSet<usize>,
    port_targets: &BTreeMap<(usize, usize), usize>,
    known_degrees: &BTreeMap<usize, usize>,
    avoid_ports: &BTreeSet<(usize, usize)>,
    agent_id: usize,
) -> Option<usize> {
    if targets.is_empty() || targets.contains(&start) {
        return None;
    }
    let mut visited: BTreeSet<usize> = BTreeSet::new();
    let mut queue: VecDeque<(usize, usize)> = VecDeque::new();
    visited.insert(start);

    let start_deg = *known_degrees.get(&start).unwrap_or(&0);
    for offset in 0..start_deg {
        let p = (offset + agent_id) % start_deg;
        if avoid_ports.contains(&(start, p)) {
            continue;
        }
        if let Some(&nb) = port_targets.get(&(start, p)) {
            if targets.contains(&nb) {
                return Some(p);
            }
            if visited.insert(nb) {
                queue.push_back((nb, p));
            }
        }
    }

    while let Some((u, first_port)) = queue.pop_front() {
        let deg = *known_degrees.get(&u).unwrap_or(&0);
        for p in 0..deg {
            if avoid_ports.contains(&(u, p)) {
                continue;
            }
            if let Some(&nb) = port_targets.get(&(u, p)) {
                if targets.contains(&nb) {
                    return Some(first_port);
                }
                if visited.insert(nb) {
                    queue.push_back((nb, first_port));
                }
            }
        }
    }
    None
}

fn gray_port_busy(agent: &AgentState, view: &LocalView, comm: CommModel, port: usize) -> bool {
    match comm {
        CommModel::Whiteboard => matches!(
            view.board_ports.get(port),
            Some(PortMark::GrayActive { .. } | PortMark::Active { .. })
        ),
        CommModel::Tokens => view.port_tokens[port] > 0,
        CommModel::F2f => {
            agent.f2f_active_probes.contains_key(&(view.node, port))
                || matches!(
                    agent.known_ports.get(&(view.node, port)),
                    Some(PortMark::Active { .. })
                )
        }
    }
}

/// Pure, hole-blind decision function for an honest agent.
///
/// Inspects ONLY `agent`, `view` (local node state), and `params` (public model
/// parameters). Never accesses hidden hole or black-link coordinates.
pub fn decide_honest(agent: &AgentState, view: &LocalView, params: &PublicParams) -> HonestAction {
    // 1. Always complete Cautious Walk ProbeReturn first.
    if let AgentMode::ProbeReturn { return_port, .. } = agent.mode {
        if *view.port_available.get(return_port).unwrap_or(&false) {
            return HonestAction::ProbeReturn { port: return_port };
        }
        return HonestAction::TemporalDelay {
            desired_port: return_port,
        };
    }

    let safe = agent.effective_safe_nodes(params.fault_bound);

    // 2. Check trusted board Found note (only when fault_bound == 0, and never contradicts own_safe_nodes).
    if params.comm == CommModel::Whiteboard && params.fault_bound == 0 {
        if let Some(BoardNote::FoundHoles { holes, .. }) = &view.board_note {
            let consistent = holes.len() == params.expected_holes
                && (params.hole_kind_is_gray
                    || holes.iter().all(|h| !agent.own_safe_nodes.contains(h)));
            if consistent && params.expected_black_links == 0 {
                return HonestAction::Terminate {
                    holes: holes.clone(),
                    black_links: Vec::new(),
                };
            }
        }
        if let Some(BoardNote::FoundBlackLinks { black_links, .. }) = &view.board_note {
            let consistent = black_links.len() == params.expected_black_links
                && black_links.iter().all(|e| !agent.safe_edges.contains(e));
            if consistent && params.expected_holes == 0 {
                return HonestAction::Terminate {
                    holes: Vec::new(),
                    black_links: black_links.clone(),
                };
            }
        }
    }

    // 3. Check termination from local safe knowledge.
    if params.hole_kind_is_gray {
        if params.expected_holes > 0 && agent.suspected_gray.len() == params.expected_holes {
            return HonestAction::Terminate {
                holes: agent.suspected_gray.iter().copied().collect(),
                black_links: Vec::new(),
            };
        }
    } else if params.expected_holes > 0 && safe.len() == params.nodes - params.expected_holes {
        return HonestAction::Terminate {
            holes: (0..params.nodes).filter(|v| !safe.contains(v)).collect(),
            black_links: Vec::new(),
        };
    }
    if params.expected_black_links > 0 && params.fault_bound == 0 {
        if let Some(black_links) = deduce_black_links(
            params.nodes,
            params.total_edges,
            params.expected_black_links,
            safe,
            &agent.safe_edges,
            &agent.known_degrees,
        ) {
            return HonestAction::Terminate {
                holes: Vec::new(),
                black_links,
            };
        }
    }

    // Once ordinary exploration stalls, re-probe verified edges to obtain
    // independent evidence. Never use a failed probe as a navigation edge.
    if params.hole_kind_is_gray {
        let waiting_for_token = agent.token_seen.iter().any(|(&(u, _), &(since, _))| {
            u == view.node
                && view.step.saturating_sub(since)
                    < params.temporal_bound.saturating_mul(2).saturating_add(2)
        });
        let waiting_for_witness = agent.f2f_active_probes.keys().any(|&(u, _)| u == view.node);
        if waiting_for_token || (params.fault_bound == 0 && waiting_for_witness) {
            return HonestAction::Wait;
        }
    }

    if agent.mode == AgentMode::GrayProbe {
        let avoid: BTreeSet<_> = agent
            .port_targets
            .iter()
            .filter_map(|(&(u, p), &v)| {
                let blocked = agent.suspected_gray.contains(&v)
                    || agent.gray_failed_pairs.contains(&canonical_edge(u, v))
                    || (u == view.node && gray_port_busy(agent, view, params.comm, p));
                blocked.then_some((u, p))
            })
            .collect();
        for offset in 0..view.degree {
            let p = (agent.id + agent.gray_probe_cursor + offset) % view.degree;
            if agent.port_targets.contains_key(&(view.node, p))
                && !avoid.contains(&(view.node, p))
                && view.colocated_rank == 0
                && (params.comm != CommModel::Tokens || agent.tokens > 0)
            {
                return if view.port_available[p] {
                    HonestAction::Probe {
                        port: p,
                        is_gray_probe: true,
                    }
                } else {
                    HonestAction::TemporalDelay { desired_port: p }
                };
            }
        }
        let origins: BTreeSet<_> = agent
            .port_targets
            .keys()
            .filter_map(|&(u, p)| (u != view.node && !avoid.contains(&(u, p))).then_some(u))
            .collect();
        if let Some(port) = bfs_first_port(
            view.node,
            &origins,
            &agent.port_targets,
            &agent.known_degrees,
            &avoid,
            agent.id,
        ) {
            return if view.port_available[port] {
                HonestAction::MoveSafe { port }
            } else {
                HonestAction::TemporalDelay { desired_port: port }
            };
        }
        return HonestAction::Wait;
    }

    // 5. SyncSafe mode (Whiteboard, fault_bound == 0): traverse known Safe ports
    // to read every reachable safe whiteboard before resuming risky probes.
    if agent.mode == AgentMode::SyncSafe {
        // First, check if any port at `view.node` is marked `Safe` on the board and leads
        // to an unvisited node in this sync sweep.
        for offset in 0..view.degree {
            let p = (offset + agent.id) % view.degree;
            if matches!(view.board_ports.get(p), Some(PortMark::Safe)) {
                let leads_to_unvisited = match agent.port_targets.get(&(view.node, p)) {
                    Some(&nb) => !agent.sync_visited.contains(&nb),
                    None => true,
                };
                if leads_to_unvisited {
                    if *view.port_available.get(p).unwrap_or(&false) {
                        return HonestAction::MoveSafe { port: p };
                    }
                    return HonestAction::TemporalDelay { desired_port: p };
                }
            }
        }

        // Next, BFS across known safe edges to any safe node not yet in `sync_visited`.
        let unvisited_safe: BTreeSet<usize> = agent
            .known_degrees
            .keys()
            .copied()
            .filter(|u| !agent.sync_visited.contains(u))
            .collect();
        let avoid_sync: BTreeSet<(usize, usize)> = agent
            .known_ports
            .iter()
            .filter_map(|(&(u, p), m)| {
                if matches!(m, PortMark::Active { .. } | PortMark::GrayActive { .. }) {
                    Some((u, p))
                } else {
                    None
                }
            })
            .collect();
        if let Some(first_p) = bfs_first_port(
            view.node,
            &unvisited_safe,
            &agent.port_targets,
            &agent.known_degrees,
            &avoid_sync,
            agent.id,
        ) {
            if *view.port_available.get(first_p).unwrap_or(&false) {
                return HonestAction::MoveSafe { port: first_p };
            }
            return HonestAction::TemporalDelay {
                desired_port: first_p,
            };
        }
        // Finished sweeping all reachable safe nodes!
        return HonestAction::FinishSync;
    }

    // 6. In F2F mode, if this agent is currently witnessing an active partner probe
    // at `view.node`, stay at `view.node` until either partner returns or timeout fires.
    if params.comm == CommModel::F2f && params.timing == Timing::Sync && params.fault_bound == 0 {
        let witnessing_here = agent
            .f2f_active_probes
            .iter()
            .any(|(&(n, _p), probe)| n == view.node && probe.by != agent.id);
        if witnessing_here {
            return HonestAction::Wait;
        }
    }

    // 7. Explore mode — classify ports at current node `view.node`.
    let mut safe_unvisited_ports: Vec<usize> = Vec::new();
    let mut unexplored_ports: Vec<usize> = Vec::new();
    let mut active_ports: BTreeSet<usize> = BTreeSet::new();

    for offset in 0..view.degree {
        let p = (offset + agent.id) % view.degree;
        let is_token_marked =
            params.comm == CommModel::Tokens && *view.port_tokens.get(p).unwrap_or(&0) > 0;
        let board_mark = if params.comm == CommModel::Whiteboard {
            view.board_ports.get(p).copied()
        } else {
            None
        };
        let local_mark = agent.known_ports.get(&(view.node, p)).copied();
        let f2f_active =
            params.comm == CommModel::F2f && agent.f2f_active_probes.contains_key(&(view.node, p));

        // Detect active/dangerous ports to avoid (Cautious Walk rule).
        // When `fault_bound > 0` on Whiteboard, check live board_mark rather than stale local Active.
        let is_active = if params.comm == CommModel::Whiteboard && params.fault_bound > 0 {
            matches!(
                board_mark,
                Some(PortMark::Active { .. } | PortMark::GrayActive { .. })
            )
        } else {
            is_token_marked
                || f2f_active
                || matches!(
                    board_mark,
                    Some(PortMark::Active { .. } | PortMark::GrayActive { .. })
                )
                || matches!(
                    local_mark,
                    Some(PortMark::Active { .. } | PortMark::GrayActive { .. })
                )
        };

        if is_active {
            active_ports.insert(p);
            continue;
        }

        let is_safe_local = matches!(local_mark, Some(PortMark::Safe));
        let is_safe_board = params.fault_bound == 0 && matches!(board_mark, Some(PortMark::Safe));

        if is_safe_board && !is_safe_local {
            safe_unvisited_ports.push(p);
        } else if !is_safe_local && !is_safe_board {
            unexplored_ports.push(p);
        }
    }

    // 7a. Safe-first traversal at current node (zero risk!).
    if !safe_unvisited_ports.is_empty() {
        let pick = safe_unvisited_ports[view.colocated_rank % safe_unvisited_ports.len()];
        if *view.port_available.get(pick).unwrap_or(&false) {
            return HonestAction::MoveSafe { port: pick };
        }
        for &p in &safe_unvisited_ports {
            if *view.port_available.get(p).unwrap_or(&false) {
                return HonestAction::MoveSafe { port: p };
            }
        }
        return HonestAction::TemporalDelay { desired_port: pick };
    }

    // 7b. Probe an unexplored port at current node (Cautious Walk).
    let watching_async_probe = params.comm == CommModel::F2f
        && params.timing == Timing::Async
        && agent.f2f_active_probes.keys().any(|&(u, _)| u == view.node);
    if !unexplored_ports.is_empty() && !watching_async_probe {
        // In F2F mode with a co-located buddy at `view.node`:
        // Rank 0 probes port 0 while Rank >= 1 stays as witness at `view.node`!
        if params.comm == CommModel::F2f && view.colocated_count >= 2 {
            let prober_rank = if params.expected_black_links > 0 {
                view.round % view.colocated_count
            } else {
                0
            };
            if view.colocated_rank == prober_rank {
                let pick = unexplored_ports[0];
                if *view.port_available.get(pick).unwrap_or(&false) {
                    return HonestAction::Probe {
                        port: pick,
                        is_gray_probe: false,
                    };
                }
                for &p in &unexplored_ports {
                    if *view.port_available.get(p).unwrap_or(&false) {
                        return HonestAction::Probe {
                            port: p,
                            is_gray_probe: false,
                        };
                    }
                }
                return HonestAction::TemporalDelay { desired_port: pick };
            } else {
                // Witness waits at `view.node` for Rank 0's probe!
                return HonestAction::Wait;
            }
        }

        // In Whiteboard / Tokens / Solo-F2F: spread co-located agents across distinct ports.
        if view.colocated_rank < unexplored_ports.len()
            || (params.expected_black_links > 0
                && view.round % view.colocated_count.max(1) == view.colocated_rank)
        {
            let pick = unexplored_ports[view.colocated_rank % unexplored_ports.len()];
            let can_probe = params.comm != CommModel::Tokens || agent.tokens > 0;
            if can_probe {
                if *view.port_available.get(pick).unwrap_or(&false) {
                    return HonestAction::Probe {
                        port: pick,
                        is_gray_probe: false,
                    };
                }
                for &p in &unexplored_ports {
                    if *view.port_available.get(p).unwrap_or(&false) {
                        return HonestAction::Probe {
                            port: p,
                            is_gray_probe: false,
                        };
                    }
                }
                return HonestAction::TemporalDelay { desired_port: pick };
            }
        }
    }

    // 7c. Navigate via BFS over known safe subgraph to the nearest safe node that still has
    // an unexplored port.
    let mut frontier_nodes: BTreeSet<usize> = BTreeSet::new();
    for (&u, &deg) in &agent.known_degrees {
        if u == view.node {
            continue;
        }
        for p in 0..deg {
            let m = agent.known_ports.get(&(u, p)).copied();
            if (m.is_none() || matches!(m, Some(PortMark::Unexplored)))
                && !agent.f2f_active_probes.contains_key(&(u, p))
            {
                frontier_nodes.insert(u);
                break;
            }
        }
    }

    let avoid_ports: BTreeSet<(usize, usize)> = active_ports
        .iter()
        .map(|&p| (view.node, p))
        .chain(agent.known_ports.iter().filter_map(|(&(u, p), m)| {
            if matches!(m, PortMark::Active { .. } | PortMark::GrayActive { .. }) {
                Some((u, p))
            } else {
                None
            }
        }))
        .collect();

    if let Some(first_p) = bfs_first_port(
        view.node,
        &frontier_nodes,
        &agent.port_targets,
        &agent.known_degrees,
        &avoid_ports,
        agent.id,
    ) {
        if *view.port_available.get(first_p).unwrap_or(&false) {
            return HonestAction::MoveSafe { port: first_p };
        }
        return HonestAction::TemporalDelay {
            desired_port: first_p,
        };
    }

    // 7d. Canonical rendezvous in F2F/Tokens/Dispersed mode: walk to `min(safe_nodes)`
    // so dispersed surviving agents meet and merge their maps.
    if let Some(&rendezvous) = safe.iter().next() {
        if rendezvous != view.node {
            let mut target = BTreeSet::new();
            target.insert(rendezvous);
            if let Some(first_p) = bfs_first_port(
                view.node,
                &target,
                &agent.port_targets,
                &agent.known_degrees,
                &avoid_ports,
                agent.id,
            ) {
                if *view.port_available.get(first_p).unwrap_or(&false) {
                    return HonestAction::MoveSafe { port: first_p };
                }
                return HonestAction::TemporalDelay {
                    desired_port: first_p,
                };
            }
        }
    }

    // 7e. Before giving up to Wait in Whiteboard mode, run one SyncSafe sweep to
    // refresh any transiently-Active ports that partners may have since marked Safe.
    if params.comm == CommModel::Whiteboard
        && params.fault_bound == 0
        && !agent.stale_resync_done
        && agent.known_degrees.len() > 1
    {
        return HonestAction::StartSync;
    }

    if params.hole_kind_is_gray && params.fault_bound == 0 && !agent.port_targets.is_empty() {
        return HonestAction::EnterGrayProbe;
    }
    HonestAction::Wait
}

// ---------------------------------------------------------------------------
// Events, Metrics, Outcome, and Simulator
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GraphOutcome {
    Running,
    Solved,
    Failed,
    Incomplete,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
pub struct GraphMetrics {
    pub whiteboard_writes: usize,
    pub f2f_exchanges: usize,
    pub token_placements: usize,
    pub token_pickups: usize,
    pub temporal_delays: usize,
    pub gray_hole_passes: usize,
    pub gray_hole_absorptions: usize,
    pub black_link_absorptions: usize,
    pub byzantine_lies: usize,
    pub forged_id_events: usize,
    pub arbitrary_moves: usize,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum GraphEvent {
    ProbeStart {
        step: usize,
        agent: usize,
        from: usize,
        port: usize,
        is_gray_probe: bool,
    },
    MoveSafe {
        step: usize,
        agent: usize,
        from: usize,
        to: usize,
        port: usize,
    },
    ProbeReturnComplete {
        step: usize,
        agent: usize,
        from: usize,
        to: usize,
        safe_port: usize,
    },
    Destroyed {
        step: usize,
        agent: usize,
        cause: DeathCause,
    },
    Crashed {
        step: usize,
        agent: usize,
        node: usize,
    },
    TemporalDelay {
        step: usize,
        agent: usize,
        node: usize,
        port: usize,
    },
    GrayHolePass {
        step: usize,
        agent: usize,
        node: usize,
    },
    F2fExchange {
        step: usize,
        node: usize,
        agents: Vec<usize>,
    },
    TokenPlaced {
        step: usize,
        agent: usize,
        node: usize,
        port: usize,
    },
    TokenPicked {
        step: usize,
        agent: usize,
        node: usize,
        port: usize,
    },
    ByzantineAction {
        step: usize,
        agent: usize,
        forged_id: Option<usize>,
        node: usize,
        detail: String,
    },
    Terminated {
        step: usize,
        agent: usize,
        holes: Vec<usize>,
        black_links: Vec<(usize, usize)>,
    },
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct GraphBhsSummary {
    pub algorithm: &'static str,
    pub topology: &'static str,
    pub nodes: usize,
    pub edges: usize,
    pub timing: Timing,
    pub policy: String,
    pub placement: String,
    pub comm: &'static str,
    pub node_memory: &'static str,
    pub node_ids: &'static str,
    pub knowledge: GraphKnowledge,
    pub dynamics: String,
    pub hole_kind: &'static str,
    pub holes: Vec<usize>,
    pub black_links: Vec<(usize, usize)>,
    pub agents: usize,
    pub initial_positions: Vec<usize>,
    pub faults: FaultSummary,
    pub outcome: GraphOutcome,
    pub complete: bool,
    pub steps: usize,
    pub rounds: usize,
    pub total_moves: usize,
    pub moves: Vec<usize>,
    pub alive: Vec<bool>,
    pub crashed: Vec<bool>,
    pub honest_survivors: usize,
    pub honest_lost: usize,
    pub tokens_held: Vec<usize>,
    pub tokens_at_nodes: Vec<usize>,
    pub discovered_holes: Vec<usize>,
    pub discovered_black_links: Vec<(usize, usize)>,
    pub metrics: GraphMetrics,
    pub dropped_events: usize,
    pub note: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct GraphKnowledge {
    pub n: usize,
    pub m: usize,
    pub k: usize,
    pub expected_holes: usize,
    pub expected_black_links: usize,
    pub fault_bound: usize,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct FaultSummary {
    pub crash: Vec<CrashSpec>,
    pub weak_byzantine: Vec<usize>,
    pub strong_byzantine: Vec<usize>,
}

#[derive(Clone, Debug, Serialize)]
pub struct GraphBhsRunFile {
    pub format: &'static str,
    pub version: u32,
    pub config: GraphBhsConfig,
    pub summary: GraphBhsSummary,
    pub events: Vec<GraphEvent>,
}

#[derive(Clone, Debug)]
pub struct GraphBhsSim {
    pub config: GraphBhsConfig,
    pub graph: Graph,
    pub holes: BTreeSet<usize>,
    pub black_links: BTreeSet<(usize, usize)>,
    pub initial_positions: Vec<usize>,
    pub agents: Vec<AgentState>,
    pub boards: Vec<Whiteboard>,
    /// Per-node, per-port token counts (used only when `comm == Tokens`).
    pub port_tokens: Vec<Vec<usize>>,
    /// Per-node loose token pile (used only when `comm == Tokens`).
    pub node_tokens: Vec<usize>,
    pub metrics: GraphMetrics,
    pub events: Vec<GraphEvent>,
    pub step: usize,
    pub rounds: usize,
    pub outcome: GraphOutcome,
    pub note: Option<String>,
    rr_cursor: usize,
    rng_state: u64,
    last_agent: Option<usize>,
    last_agent_streak: usize,
    quiescent_ticks: usize,
    sweep_pending: u64,
    sweep_progress: bool,
    spanning_tree: Vec<bool>,
    dropped_events: usize,
    last_events: Vec<GraphEvent>,
}

impl GraphBhsSim {
    pub fn new(mut config: GraphBhsConfig) -> Result<Self, String> {
        let graph = Graph::from_topology(&config.topology)?;
        let n = graph.nodes;

        if config.agents == 0 || config.agents > 64 {
            return Err(format!("agents must be 1..=64, got {}", config.agents));
        }

        config.holes.sort_unstable();
        config.holes.dedup();
        for &h in &config.holes {
            if h >= n {
                return Err(format!("hole {h} out of range for {n} nodes"));
            }
        }
        let mut bl_set: BTreeSet<(usize, usize)> = BTreeSet::new();
        for &(u, v) in &config.black_links {
            if u >= n || v >= n || u == v {
                return Err(format!("invalid black link ({u},{v}) for {n} nodes"));
            }
            let e = canonical_edge(u, v);
            if !graph.has_edge(e.0, e.1) {
                return Err(format!(
                    "black link ({},{}) is not an edge in graph",
                    e.0, e.1
                ));
            }
            bl_set.insert(e);
        }
        config.black_links = bl_set.iter().copied().collect();

        if config.holes.is_empty() && config.black_links.is_empty() {
            return Err("must specify at least one hole or black link".into());
        }

        if !config.holes.is_empty() && !bl_set.is_empty() {
            return Err("combined vertex holes and black links are unsupported".into());
        }
        if bl_set.len() > 4 {
            return Err("at most 4 black links are supported".into());
        }
        let holes: BTreeSet<usize> = config.holes.iter().copied().collect();
        let Some(start) = (0..n).find(|v| !holes.contains(v)) else {
            return Err("cannot have every vertex be a hole".into());
        };
        let mut reachable = BTreeSet::from([start]);
        let mut pending = vec![start];
        while let Some(u) = pending.pop() {
            for link in &graph.adj[u] {
                let v = link.neighbor;
                if !holes.contains(&v)
                    && !bl_set.contains(&canonical_edge(u, v))
                    && reachable.insert(v)
                {
                    pending.push(v);
                }
            }
        }
        if reachable.len() != n - holes.len() {
            return Err(
                "graph must remain connected after removing vertex holes and black links".into(),
            );
        }

        if config.effective_fault_bound()
            < config.weak_byzantine.len() + config.strong_byzantine.len()
        {
            return Err("fault_bound must cover all configured Byzantine agents".into());
        }

        if let HoleKind::Gray {
            period,
            active_phase,
            pattern,
        } = &config.hole_kind
        {
            if config.timing == Timing::Async {
                return Err(
                    "gray holes require synchronous timing: asynchronous delays are unbounded"
                        .into(),
                );
            }
            if !config.crash.is_empty() {
                return Err("gray holes cannot be combined with crash faults: a missing prober is ambiguous".into());
            }
            if let Some(pat) = pattern {
                if pat.is_empty() || !pat.iter().any(|&b| b) {
                    return Err(
                        "gray-hole pattern must be non-empty and active at least once".into(),
                    );
                }
            } else if *period == 0 || *active_phase == 0 {
                return Err("gray-hole period and active_phase must be >= 1".into());
            }
        }

        if let Dynamics::Periodic { period } = config.dynamics {
            if period < 2 {
                return Err("periodic dynamics requires period >= 2".into());
            }
        }

        let mut roles = vec![FaultRole::Honest; config.agents];
        for c in &config.crash {
            if c.agent >= config.agents {
                return Err(format!("crash agent {} out of range", c.agent));
            }
            if roles[c.agent] != FaultRole::Honest {
                return Err(format!("agent {} has multiple fault roles", c.agent));
            }
            roles[c.agent] = FaultRole::Crash { at_step: c.at_step };
        }
        for &w in &config.weak_byzantine {
            if w >= config.agents {
                return Err(format!("weak-byzantine agent {w} out of range"));
            }
            if roles[w] != FaultRole::Honest {
                return Err(format!("agent {w} has multiple fault roles"));
            }
            roles[w] = FaultRole::WeakByzantine;
        }
        for &s in &config.strong_byzantine {
            if s >= config.agents {
                return Err(format!("strong-byzantine agent {s} out of range"));
            }
            if roles[s] != FaultRole::Honest {
                return Err(format!("agent {s} has multiple fault roles"));
            }
            roles[s] = FaultRole::StrongByzantine;
        }

        let safe_vertices: Vec<usize> = (0..n).filter(|v| !holes.contains(v)).collect();
        let initial_positions: Vec<usize> = match &config.placement {
            Placement::Rooted { home } => {
                if *home >= n {
                    return Err(format!("rooted home {home} out of range for {n} nodes"));
                }
                if holes.contains(home) {
                    return Err(format!("rooted home {home} cannot be a hole"));
                }
                vec![*home; config.agents]
            }
            Placement::Dispersed => {
                if config.agents > safe_vertices.len() {
                    return Err("dispersed placement requires one non-hole vertex per agent".into());
                }
                (0..config.agents)
                    .map(|i| safe_vertices[i * safe_vertices.len() / config.agents])
                    .collect()
            }
            Placement::Explicit { positions } => {
                if positions.len() != config.agents {
                    return Err(format!(
                        "explicit placement has {} positions, expected {} agents",
                        positions.len(),
                        config.agents
                    ));
                }
                for &p in positions {
                    if p >= n {
                        return Err(format!("explicit position {p} out of range for {n} nodes"));
                    }
                    if holes.contains(&p) {
                        return Err(format!("explicit position {p} cannot be a hole"));
                    }
                }
                positions.clone()
            }
        };

        let init_tokens = if config.comm == CommModel::Tokens {
            config.tokens_per_agent.max(1)
        } else {
            0
        };
        let target_safe = n.saturating_sub(holes.len());
        let init_quota = ((target_safe.saturating_sub(1)) / config.agents.max(2)).max(1);
        let agents: Vec<AgentState> = (0..config.agents)
            .map(|id| {
                let start = initial_positions[id];
                AgentState::new(
                    id,
                    roles[id],
                    start,
                    init_tokens,
                    graph.degree(start),
                    init_quota,
                )
            })
            .collect();

        let boards: Vec<Whiteboard> = (0..n).map(|u| Whiteboard::new(graph.degree(u))).collect();
        let port_tokens: Vec<Vec<usize>> = (0..n).map(|u| vec![0; graph.degree(u)]).collect();
        let node_tokens = vec![0; n];

        let rng_state = match config.policy {
            SchedulePolicy::Random { seed } => seed.wrapping_add(0x9E37_79B9_7F4A_7C15),
            _ => 1,
        };

        let spanning_tree = match config.dynamics {
            Dynamics::OneIntervalSeeded { seed } => graph.seeded_spanning_tree(seed),
            _ => Vec::new(),
        };

        let mut sim = Self {
            config,
            graph,
            holes,
            black_links: bl_set,
            initial_positions,
            agents,
            boards,
            port_tokens,
            node_tokens,
            metrics: GraphMetrics::default(),
            events: Vec::new(),
            step: 0,
            rounds: 0,
            outcome: GraphOutcome::Running,
            note: None,
            rr_cursor: 0,
            rng_state,
            last_agent: None,
            last_agent_streak: 0,
            quiescent_ticks: 0,
            sweep_pending: 0,
            sweep_progress: false,
            spanning_tree,
            dropped_events: 0,
            last_events: Vec::new(),
        };

        if sim.config.comm == CommModel::Whiteboard {
            for id in 0..sim.agents.len() {
                if sim.agents[id].is_honest() {
                    let u = sim.agents[id].node;
                    sim.boards[u].safe_nodes.insert(u);
                    sim.boards[u].known_degrees.insert(u, sim.graph.degree(u));
                }
            }
        }

        Ok(sim)
    }

    pub fn public_params(&self) -> PublicParams {
        PublicParams {
            nodes: self.graph.nodes,
            total_edges: self.graph.edges.len(),
            total_agents: self.agents.len(),
            expected_holes: self.holes.len(),
            expected_black_links: self.black_links.len(),
            hole_kind_is_gray: self.config.hole_kind.is_gray(),
            gray_period_bound: self.config.hole_kind.period_bound(),
            comm: self.config.comm,
            timing: self.config.timing,
            fault_bound: self.config.effective_fault_bound(),
            temporal_bound: self.config.dynamics.period_bound(),
        }
    }

    fn next_rand(&mut self) -> u64 {
        self.rng_state = self.rng_state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        mix_seed(self.rng_state)
    }

    fn edge_available_at(&self, edge: usize, round: usize) -> bool {
        self.graph
            .edge_available_with_tree(edge, round, self.config.dynamics, &self.spanning_tree)
    }

    fn edge_available(&self, edge: usize) -> bool {
        self.edge_available_at(edge, self.rounds)
    }

    fn record(&mut self, event: GraphEvent) {
        self.last_events.push(event.clone());
        if self.events.len() < MAX_GRAPH_EVENTS {
            self.events.push(event);
        } else {
            self.dropped_events += 1;
        }
    }

    /// Run until Solved, Failed, Incomplete (quiescence), or the step limit.
    pub fn run(&mut self, max_steps: usize) -> GraphOutcome {
        let max_steps = max_steps.min(MAX_GRAPH_STEPS);
        while self.outcome == GraphOutcome::Running && self.step < max_steps {
            self.step_once();
        }
        if self.outcome == GraphOutcome::Running {
            self.outcome = GraphOutcome::Incomplete;
            self.note = Some(format!("reached max_steps ({max_steps})"));
        }
        self.outcome
    }

    fn apply_crashes(&mut self) {
        for id in 0..self.agents.len() {
            if let FaultRole::Crash { at_step } = self.agents[id].role {
                if self.agents[id].alive && !self.agents[id].crashed && self.step >= at_step {
                    let node = self.agents[id].node;
                    self.agents[id].crashed = true;
                    self.agents[id].alive = false;
                    self.agents[id].death_cause = Some(DeathCause::Crashed {
                        node,
                        step: self.step,
                    });
                    self.record(GraphEvent::Crashed {
                        step: self.step,
                        agent: id,
                        node,
                    });
                }
            }
        }
    }

    fn probe_timeout(&self) -> usize {
        self.config
            .dynamics
            .period_bound()
            .saturating_mul(2)
            .saturating_add(2)
    }

    /// Co-located communication is attributed to claimed IDs. A strong
    /// Byzantine sender can present the same forged fact under multiple IDs.
    fn exchange_f2f_at(&mut self, node: usize) {
        if self.config.comm == CommModel::Whiteboard {
            return;
        }
        let present: Vec<_> = self
            .agents
            .iter()
            .filter(|a| a.alive && !a.crashed && a.node == node)
            .map(|a| a.id)
            .collect();
        if present.len() < 2 {
            return;
        }

        let mut votes = BTreeMap::<MemoryFact, BTreeSet<usize>>::new();
        let fault_bound = self.config.effective_fault_bound();
        let mut lies = Vec::new();
        for &id in &present {
            let agent = &self.agents[id];
            if agent.is_byzantine() {
                let fake_node = (node + 1) % self.graph.nodes;
                let votes = votes.entry(MemoryFact::Visited(fake_node)).or_default();
                votes.insert(id);
                let forged = (agent.role == FaultRole::StrongByzantine)
                    .then_some((id + 1) % self.agents.len());
                if let Some(by) = forged {
                    votes.insert(by);
                    self.metrics.forged_id_events += 1;
                }
                lies.push((id, forged));
            } else {
                for fact in agent.shared_facts() {
                    votes.entry(fact).or_default().insert(id);
                }
            }
        }
        for (agent, forged_id) in lies {
            self.metrics.byzantine_lies += 1;
            self.record(GraphEvent::ByzantineAction {
                step: self.step,
                agent,
                forged_id,
                node,
                detail: "f2f_false_visit".into(),
            });
        }
        let trusted: Vec<_> = votes
            .into_iter()
            .filter_map(|(fact, ids)| (ids.len() > fault_bound).then_some(fact))
            .collect();

        let expected_holes = self.holes.len();
        let expected_links = self.black_links.len();
        let gray = self.config.hole_kind.is_gray();
        let mut changed = false;
        for id in present.iter().copied() {
            let a = &mut self.agents[id];
            if a.is_byzantine() {
                continue;
            }
            for fact in &trusted {
                changed |= match fact {
                    MemoryFact::Visited(v) => a.safe_nodes.insert(*v),
                    MemoryFact::Edge(edge) => a.safe_edges.insert(*edge),
                    MemoryFact::Degree(u, degree) => {
                        a.known_degrees.insert(*u, *degree) != Some(*degree)
                    }
                    MemoryFact::Target(key, target) => {
                        a.port_targets.insert(*key, *target) != Some(*target)
                    }
                    MemoryFact::Returned(key) => {
                        if !gray {
                            a.f2f_active_probes.remove(key);
                        }
                        a.known_ports.insert(*key, PortMark::Safe) != Some(PortMark::Safe)
                    }
                    MemoryFact::GrayFailure(pair) if fault_bound == 0 => {
                        a.gray_failed_pairs.insert(*pair)
                    }
                    MemoryFact::Answer(holes, links)
                        if fault_bound == 0
                            && a.mode != AgentMode::Done
                            && !matches!(a.mode, AgentMode::ProbeReturn { .. })
                            && holes.len() == expected_holes
                            && links.len() == expected_links
                            && (gray || holes.iter().all(|h| !a.own_safe_nodes.contains(h)))
                            && links.iter().all(|e| !a.safe_edges.contains(e)) =>
                    {
                        a.known_holes = Some(holes.clone());
                        a.known_black_links = Some(links.clone());
                        a.mode = AgentMode::Done;
                        true
                    }
                    _ => false,
                };
            }
            if gray {
                a.refresh_gray_evidence(expected_holes);
            }
        }
        if changed || self.config.comm == CommModel::F2f {
            self.metrics.f2f_exchanges += 1;
            self.record(GraphEvent::F2fExchange {
                step: self.step,
                node,
                agents: present,
            });
        }
    }

    /// Synchronize an honest agent's local memory with the current node's whiteboard.
    fn read_whiteboard(&mut self, agent_id: usize) {
        if self.config.comm != CommModel::Whiteboard {
            return;
        }
        let u = self.agents[agent_id].node;
        let fault_bound = self.config.effective_fault_bound();
        let gray_wait = self.probe_timeout();
        let step = self.step;
        let board = &self.boards[u];
        let a = &mut self.agents[agent_id];
        if a.mode == AgentMode::SyncSafe {
            a.sync_visited.insert(u);
        }
        if fault_bound != 0 {
            return;
        }
        let prev_knowledge = a.safe_nodes.len() + a.safe_edges.len() + a.gray_failed_pairs.len();
        a.safe_nodes.extend(&board.safe_nodes);
        a.safe_edges.extend(&board.safe_edges);
        a.known_degrees.extend(&board.known_degrees);
        a.port_targets.extend(&board.known_port_targets);
        a.gray_failed_pairs.extend(&board.gray_failed_pairs);
        if a.safe_nodes.len() + a.safe_edges.len() + a.gray_failed_pairs.len() > prev_knowledge {
            a.stale_resync_done = false;
        }
        for (p, &mark) in board.ports.iter().enumerate() {
            match mark {
                PortMark::Safe => {
                    if matches!(
                        a.known_ports.get(&(u, p)),
                        Some(PortMark::Active { .. } | PortMark::GrayActive { .. })
                    ) {
                        a.known_ports.remove(&(u, p));
                        a.stale_resync_done = false;
                    }
                    if a.port_targets.contains_key(&(u, p)) {
                        a.known_ports.insert((u, p), PortMark::Safe);
                    }
                }
                PortMark::Active { .. } => {
                    a.known_ports.insert((u, p), mark);
                }
                PortMark::GrayActive {
                    by,
                    origin,
                    target,
                    at_step,
                } => {
                    a.known_ports.insert((u, p), mark);
                    if by != agent_id && step.saturating_sub(at_step) >= gray_wait {
                        if let Some(target) =
                            target.or_else(|| a.port_targets.get(&(u, p)).copied())
                        {
                            a.gray_failed_pairs.insert(canonical_edge(origin, target));
                        }
                    }
                }
                PortMark::Unexplored => {}
            }
        }
        if self.config.hole_kind.is_gray() {
            a.refresh_gray_evidence(self.holes.len());
        }
    }

    /// Time a continuously observed caution token using only local port observations.
    fn observe_tokens(&mut self, agent_id: usize) {
        if self.config.comm != CommModel::Tokens {
            return;
        }
        let u = self.agents[agent_id].node;
        let gray = self.config.hole_kind.is_gray() && self.config.effective_fault_bound() == 0;
        let timeout = self.probe_timeout();
        let a = &mut self.agents[agent_id];
        for (p, &count) in self.port_tokens[u].iter().enumerate() {
            if count > 0 {
                if gray || !matches!(a.known_ports.get(&(u, p)), Some(PortMark::Safe)) {
                    a.known_ports
                        .insert((u, p), PortMark::Active { by: usize::MAX });
                }
                if gray {
                    let (since, last) =
                        a.token_seen.entry((u, p)).or_insert((self.step, self.step));
                    if self.step.saturating_sub(*last) > 1 {
                        *since = self.step;
                    }
                    *last = self.step;
                    if self.step.saturating_sub(*since) >= timeout {
                        if let Some(&target) = a.port_targets.get(&(u, p)) {
                            a.gray_failed_pairs.insert(canonical_edge(u, target));
                        }
                    }
                }
            } else {
                a.token_seen.remove(&(u, p));
                if matches!(a.known_ports.get(&(u, p)), Some(PortMark::Active { .. })) {
                    a.known_ports.remove(&(u, p));
                }
            }
        }
        if gray {
            a.refresh_gray_evidence(self.holes.len());
        }
    }

    /// Only synchronous witnesses have a return deadline.
    fn check_f2f_timeouts(&mut self, agent_id: usize) {
        if self.config.comm != CommModel::F2f
            || self.config.timing != Timing::Sync
            || self.config.effective_fault_bound() != 0
        {
            return;
        }
        let wait_bound = self.probe_timeout();
        let gray = self.config.hole_kind.is_gray();
        let a = &mut self.agents[agent_id];
        a.f2f_active_probes.retain(|&(origin, port), probe| {
            if origin != a.node || self.step.saturating_sub(probe.started) < wait_bound {
                return true;
            }
            a.known_ports
                .insert((origin, port), PortMark::Active { by: probe.by });
            if gray {
                if let Some(target) = probe
                    .target
                    .or_else(|| a.port_targets.get(&(origin, port)).copied())
                {
                    a.gray_failed_pairs.insert(canonical_edge(origin, target));
                }
            }
            false
        });
        if gray {
            a.refresh_gray_evidence(self.holes.len());
        }
    }

    fn write_whiteboard_knowledge(&mut self, agent_id: usize) {
        if self.config.comm != CommModel::Whiteboard {
            return;
        }
        let u = self.agents[agent_id].node;
        let a = &self.agents[agent_id];
        let board = &mut self.boards[u];
        let before = board.safe_nodes.len()
            + board.safe_edges.len()
            + board.known_degrees.len()
            + board.gray_failed_pairs.len();
        board.safe_nodes.extend(&a.safe_nodes);
        board.safe_edges.extend(&a.safe_edges);
        board.gray_failed_pairs.extend(&a.gray_failed_pairs);
        for (&k, &v) in &a.known_degrees {
            board.known_degrees.insert(k, v);
        }
        for (&k, &v) in &a.port_targets {
            board.known_port_targets.insert(k, v);
        }
        let after = board.safe_nodes.len()
            + board.safe_edges.len()
            + board.known_degrees.len()
            + board.gray_failed_pairs.len();
        if after > before {
            board.version += 1;
            self.metrics.whiteboard_writes += 1;
        }
    }

    fn build_local_view(
        &self,
        agent_id: usize,
        colocated_rank: usize,
        colocated_count: usize,
    ) -> LocalView {
        let u = self.agents[agent_id].node;
        let deg = self.graph.degree(u);
        let port_available = (0..deg)
            .map(|p| {
                let eid = self.graph.adj[u][p].edge_id;
                self.edge_available(eid)
            })
            .collect();
        let (board_ports, board_note) = if self.config.comm == CommModel::Whiteboard {
            (self.boards[u].ports.clone(), self.boards[u].note.clone())
        } else {
            (Vec::new(), None)
        };
        let port_tokens = if self.config.comm == CommModel::Tokens {
            self.port_tokens[u].clone()
        } else {
            Vec::new()
        };
        LocalView {
            node: u,
            degree: deg,
            port_available,
            board_ports,
            board_note,
            port_tokens,
            colocated_rank,
            colocated_count,
            step: self.step,
            round: self.rounds,
        }
    }

    fn execute_byzantine(&mut self, id: usize) {
        let role = self.agents[id].role;
        let u = self.agents[id].node;
        let deg = self.graph.degree(u);
        let is_strong = role == FaultRole::StrongByzantine;
        let forged_id = if is_strong {
            self.metrics.forged_id_events += 1;
            Some((id + 1) % self.agents.len())
        } else {
            None
        };
        let fake_hole = (0..self.graph.nodes)
            .find(|v| !self.holes.contains(v))
            .unwrap_or(0);

        match self.config.comm {
            CommModel::Whiteboard => {
                let mut lied = false;
                for p in 0..deg {
                    if matches!(
                        self.boards[u].ports[p],
                        PortMark::Active { .. } | PortMark::GrayActive { .. }
                    ) {
                        self.boards[u].ports[p] = PortMark::Safe;
                        lied = true;
                    }
                }
                let by = forged_id.unwrap_or(id);
                self.boards[u].note = Some(BoardNote::FoundHoles {
                    holes: vec![fake_hole],
                    by,
                });
                self.boards[u].version += 1;
                self.metrics.whiteboard_writes += 1;
                self.metrics.byzantine_lies += 1;
                self.record(GraphEvent::ByzantineAction {
                    step: self.step,
                    agent: id,
                    forged_id,
                    node: u,
                    detail: if lied {
                        "whiteboard_clear_active_and_false_note".into()
                    } else {
                        "whiteboard_false_note".into()
                    },
                });
            }
            CommModel::Tokens => {
                let mut acted = false;
                for p in 0..deg {
                    if self.port_tokens[u][p] > 0 {
                        self.port_tokens[u][p] -= 1;
                        self.agents[id].tokens += 1;
                        self.metrics.token_pickups += 1;
                        self.metrics.byzantine_lies += 1;
                        self.record(GraphEvent::ByzantineAction {
                            step: self.step,
                            agent: id,
                            forged_id,
                            node: u,
                            detail: format!("steal_token_port_{p}"),
                        });
                        acted = true;
                        break;
                    }
                }
                if !acted && self.agents[id].tokens > 0 && deg > 0 {
                    let p = (self.step + id) % deg;
                    self.port_tokens[u][p] += 1;
                    self.agents[id].tokens -= 1;
                    self.metrics.token_placements += 1;
                    self.metrics.byzantine_lies += 1;
                    self.record(GraphEvent::ByzantineAction {
                        step: self.step,
                        agent: id,
                        forged_id,
                        node: u,
                        detail: format!("decoy_token_port_{p}"),
                    });
                }
            }
            CommModel::F2f => {
                self.exchange_f2f_at(u);
            }
        }

        if deg == 0 {
            return;
        }
        let start_p = if is_strong {
            self.metrics.arbitrary_moves += 1;
            (self.step * 7 + id * 3 + 1) % deg
        } else {
            (self.step + id) % deg
        };
        let chosen_port = (0..deg).map(|off| (start_p + off) % deg).find(|&p| {
            let link = self.graph.adj[u][p];
            self.edge_available(link.edge_id)
                && !self.holes.contains(&link.neighbor)
                && !self.black_links.contains(&canonical_edge(u, link.neighbor))
        });

        if let Some(p) = chosen_port {
            let link = self.graph.adj[u][p];
            self.agents[id].node = link.neighbor;
            self.agents[id].moves += 1;
            self.record(GraphEvent::MoveSafe {
                step: self.step,
                agent: id,
                from: u,
                to: link.neighbor,
                port: p,
            });
        }
    }

    /// Execute an honest action and report progress for quiescence detection.
    fn apply_honest_action(&mut self, id: usize, action: HonestAction) -> bool {
        let u = self.agents[id].node;
        match action {
            HonestAction::Terminate { holes, black_links } => {
                self.agents[id].known_holes = Some(holes.clone());
                self.agents[id].known_black_links = Some(black_links.clone());
                self.agents[id].mode = AgentMode::Done;
                self.agents[id].wait_streak = 0;
                if self.config.comm == CommModel::Whiteboard {
                    if !holes.is_empty() {
                        self.boards[u].note = Some(BoardNote::FoundHoles {
                            holes: holes.clone(),
                            by: id,
                        });
                    } else if !black_links.is_empty() {
                        self.boards[u].note = Some(BoardNote::FoundBlackLinks {
                            black_links: black_links.clone(),
                            by: id,
                        });
                    }
                    self.boards[u].version += 1;
                    self.metrics.whiteboard_writes += 1;
                }
                self.record(GraphEvent::Terminated {
                    step: self.step,
                    agent: id,
                    holes,
                    black_links,
                });
                true
            }
            HonestAction::EnterGrayProbe => {
                self.agents[id].mode = AgentMode::GrayProbe;
                self.agents[id].wait_streak = 0;
                true
            }
            HonestAction::StartSync => {
                self.agents[id].mode = AgentMode::SyncSafe;
                self.agents[id].sync_visited.clear();
                self.agents[id].sync_visited.insert(u);
                self.agents[id].stale_resync_done = true;
                self.agents[id].wait_streak = 0;
                true
            }
            HonestAction::FinishSync => {
                let target_safe = self.graph.nodes.saturating_sub(self.holes.len());
                let rem = target_safe.saturating_sub(self.agents[id].safe_nodes.len());
                self.agents[id].explore_quota = (rem / 2).max(1);
                self.agents[id].sync_visited.clear();
                self.agents[id].mode = AgentMode::Explore;
                self.agents[id].wait_streak = 0;
                true
            }
            HonestAction::TemporalDelay { desired_port } => {
                self.metrics.temporal_delays += 1;
                self.record(GraphEvent::TemporalDelay {
                    step: self.step,
                    agent: id,
                    node: u,
                    port: desired_port,
                });
                false
            }
            HonestAction::Wait => {
                self.agents[id].wait_streak += 1;
                false
            }
            HonestAction::Probe {
                port,
                is_gray_probe,
            } => {
                self.agents[id].wait_streak = 0;
                let link = self.graph.adj[u][port];
                if !self.edge_available(link.edge_id) {
                    self.metrics.temporal_delays += 1;
                    self.record(GraphEvent::TemporalDelay {
                        step: self.step,
                        agent: id,
                        node: u,
                        port,
                    });
                    return false;
                }

                let known_target = self.agents[id].port_targets.get(&(u, port)).copied();
                match self.config.comm {
                    CommModel::Whiteboard => {
                        if matches!(
                            self.boards[u].ports[port],
                            PortMark::Active { .. } | PortMark::GrayActive { .. }
                        ) {
                            return false;
                        }
                        self.boards[u].ports[port] = if self.config.hole_kind.is_gray() {
                            PortMark::GrayActive {
                                by: id,
                                origin: u,
                                target: known_target,
                                at_step: self.step,
                            }
                        } else {
                            PortMark::Active { by: id }
                        };
                        self.boards[u].version += 1;
                        self.metrics.whiteboard_writes += 1;
                    }
                    CommModel::Tokens => {
                        if self.port_tokens[u][port] > 0 || self.agents[id].tokens == 0 {
                            return false;
                        }
                        {
                            self.agents[id].tokens -= 1;
                            self.port_tokens[u][port] += 1;
                            self.metrics.token_placements += 1;
                            self.record(GraphEvent::TokenPlaced {
                                step: self.step,
                                agent: id,
                                node: u,
                                port,
                            });
                        }
                    }
                    CommModel::F2f => {
                        for other in 0..self.agents.len() {
                            if other != id
                                && self.agents[other].alive
                                && !self.agents[other].crashed
                                && self.agents[other].is_honest()
                                && self.agents[other].node == u
                            {
                                self.agents[other].f2f_active_probes.insert(
                                    (u, port),
                                    WitnessedProbe {
                                        by: id,
                                        target: known_target,
                                        started: self.step,
                                    },
                                );
                            }
                        }
                    }
                }

                self.record(GraphEvent::ProbeStart {
                    step: self.step,
                    agent: id,
                    from: u,
                    port,
                    is_gray_probe,
                });
                self.agents[id].moves += 1;

                if self.config.hole_kind.is_gray() {
                    self.agents[id].f2f_active_probes.clear();
                }
                let edge = canonical_edge(u, link.neighbor);
                if self.black_links.contains(&edge) {
                    self.metrics.black_link_absorptions += 1;
                    let cause = DeathCause::BlackLink {
                        from: u,
                        to: link.neighbor,
                    };
                    self.agents[id].alive = false;
                    self.agents[id].death_cause = Some(cause);
                    self.record(GraphEvent::Destroyed {
                        step: self.step,
                        agent: id,
                        cause,
                    });
                    return true;
                }

                let v = link.neighbor;
                if self.holes.contains(&v) {
                    if self.config.hole_kind.is_active_at(self.step) {
                        let cause = if self.config.hole_kind.is_gray() {
                            self.metrics.gray_hole_absorptions += 1;
                            DeathCause::GrayHole {
                                node: v,
                                step: self.step,
                            }
                        } else {
                            DeathCause::BlackHole { node: v }
                        };
                        self.agents[id].node = v;
                        self.agents[id].alive = false;
                        self.agents[id].death_cause = Some(cause);
                        self.record(GraphEvent::Destroyed {
                            step: self.step,
                            agent: id,
                            cause,
                        });
                        return true;
                    } else {
                        self.metrics.gray_hole_passes += 1;
                        self.record(GraphEvent::GrayHolePass {
                            step: self.step,
                            agent: id,
                            node: v,
                        });
                    }
                }

                let was_new_safe = self.agents[id].safe_nodes.insert(v);
                if was_new_safe {
                    self.agents[id].stale_resync_done = false;
                }
                self.agents[id].node = v;
                self.agents[id].own_safe_nodes.insert(v);
                self.agents[id].safe_edges.insert(edge);
                self.agents[id]
                    .known_degrees
                    .insert(v, self.graph.degree(v));
                self.agents[id].port_targets.insert((u, port), v);
                self.agents[id]
                    .port_targets
                    .insert((v, link.reverse_port), u);
                self.agents[id]
                    .known_ports
                    .insert((v, link.reverse_port), PortMark::Safe);
                if was_new_safe && !is_gray_probe {
                    self.agents[id].explore_quota = self.agents[id].explore_quota.saturating_sub(1);
                }
                self.agents[id].mode = AgentMode::ProbeReturn {
                    return_port: link.reverse_port,
                    from_node: u,
                    probed_port: port,
                    is_gray_probe,
                };
                if self.config.comm == CommModel::Whiteboard {
                    if self.boards[v].ports[link.reverse_port] == PortMark::Unexplored {
                        self.boards[v].ports[link.reverse_port] = PortMark::Safe;
                    }
                    self.boards[v].safe_nodes.insert(v);
                    self.boards[v].safe_edges.insert(edge);
                    self.boards[v].known_degrees.insert(v, self.graph.degree(v));
                    self.boards[v]
                        .known_port_targets
                        .insert((v, link.reverse_port), u);
                    self.boards[v].version += 1;
                    self.metrics.whiteboard_writes += 1;
                    self.read_whiteboard(id);
                } else {
                    self.exchange_f2f_at(v);
                }
                true
            }
            HonestAction::ProbeReturn { port } => {
                self.agents[id].wait_streak = 0;
                let (from_node, probed_port, is_gray_probe) = match self.agents[id].mode {
                    AgentMode::ProbeReturn {
                        from_node,
                        probed_port,
                        is_gray_probe,
                        ..
                    } => (from_node, probed_port, is_gray_probe),
                    _ => return false,
                };
                let link = self.graph.adj[u][port];
                if !self.edge_available(link.edge_id) {
                    self.metrics.temporal_delays += 1;
                    self.record(GraphEvent::TemporalDelay {
                        step: self.step,
                        agent: id,
                        node: u,
                        port,
                    });
                    return false;
                }
                if self.config.hole_kind.is_gray() {
                    self.agents[id].f2f_active_probes.clear();
                }
                self.agents[id].moves += 1;
                let edge = canonical_edge(u, from_node);
                if self.black_links.contains(&edge) {
                    self.metrics.black_link_absorptions += 1;
                    let cause = DeathCause::BlackLink {
                        from: u,
                        to: from_node,
                    };
                    self.agents[id].alive = false;
                    self.agents[id].death_cause = Some(cause);
                    self.record(GraphEvent::Destroyed {
                        step: self.step,
                        agent: id,
                        cause,
                    });
                    return true;
                }
                if self.holes.contains(&from_node) && self.config.hole_kind.is_active_at(self.step)
                {
                    let cause = if self.config.hole_kind.is_gray() {
                        self.metrics.gray_hole_absorptions += 1;
                        DeathCause::GrayHole {
                            node: from_node,
                            step: self.step,
                        }
                    } else {
                        DeathCause::BlackHole { node: from_node }
                    };
                    self.agents[id].node = from_node;
                    self.agents[id].alive = false;
                    self.agents[id].death_cause = Some(cause);
                    self.record(GraphEvent::Destroyed {
                        step: self.step,
                        agent: id,
                        cause,
                    });
                    return true;
                }

                self.agents[id].node = from_node;
                self.agents[id]
                    .known_ports
                    .insert((from_node, probed_port), PortMark::Safe);
                if is_gray_probe {
                    self.agents[id].mode = AgentMode::GrayProbe;
                    self.agents[id].gray_probe_cursor += 1;
                } else if self.config.comm == CommModel::Whiteboard
                    && self.config.effective_fault_bound() == 0
                    && self.agents[id].explore_quota == 0
                    && self.agents[id].safe_nodes.len()
                        < self.graph.nodes.saturating_sub(self.holes.len())
                {
                    // Quota reached: sweep known safe whiteboards to merge partner progress!
                    self.agents[id].mode = AgentMode::SyncSafe;
                    self.agents[id].sync_visited.clear();
                    self.agents[id].sync_visited.insert(from_node);
                } else {
                    self.agents[id].mode = AgentMode::Explore;
                }

                match self.config.comm {
                    CommModel::Whiteboard => {
                        self.boards[from_node].ports[probed_port] = PortMark::Safe;
                        self.boards[from_node]
                            .known_port_targets
                            .insert((from_node, probed_port), u);
                        self.boards[from_node].version += 1;
                        self.metrics.whiteboard_writes += 1;
                        self.write_whiteboard_knowledge(id);
                        self.read_whiteboard(id);
                    }
                    CommModel::Tokens => {
                        if self.port_tokens[from_node][probed_port] > 0 {
                            self.port_tokens[from_node][probed_port] -= 1;
                            self.agents[id].tokens += 1;
                            self.metrics.token_pickups += 1;
                            self.record(GraphEvent::TokenPicked {
                                step: self.step,
                                agent: id,
                                node: from_node,
                                port: probed_port,
                            });
                        }
                        self.exchange_f2f_at(from_node);
                    }
                    CommModel::F2f => {
                        for other in &mut self.agents {
                            if other.alive && other.node == from_node {
                                other.f2f_active_probes.remove(&(from_node, probed_port));
                            }
                        }
                        self.exchange_f2f_at(from_node);
                    }
                }
                self.record(GraphEvent::ProbeReturnComplete {
                    step: self.step,
                    agent: id,
                    from: u,
                    to: from_node,
                    safe_port: probed_port,
                });
                true
            }
            HonestAction::MoveSafe { port } => {
                self.agents[id].wait_streak = 0;
                let link = self.graph.adj[u][port];
                if !self.edge_available(link.edge_id) {
                    self.metrics.temporal_delays += 1;
                    self.record(GraphEvent::TemporalDelay {
                        step: self.step,
                        agent: id,
                        node: u,
                        port,
                    });
                    return false;
                }

                if self.config.hole_kind.is_gray() {
                    self.agents[id].f2f_active_probes.clear();
                }
                self.agents[id].moves += 1;
                let v = link.neighbor;
                let edge = canonical_edge(u, v);

                if self.black_links.contains(&edge) {
                    self.metrics.black_link_absorptions += 1;
                    let cause = DeathCause::BlackLink { from: u, to: v };
                    self.agents[id].alive = false;
                    self.agents[id].death_cause = Some(cause);
                    self.record(GraphEvent::Destroyed {
                        step: self.step,
                        agent: id,
                        cause,
                    });
                    return true;
                }
                if self.holes.contains(&v) {
                    if self.config.hole_kind.is_active_at(self.step) {
                        let cause = if self.config.hole_kind.is_gray() {
                            self.metrics.gray_hole_absorptions += 1;
                            DeathCause::GrayHole {
                                node: v,
                                step: self.step,
                            }
                        } else {
                            DeathCause::BlackHole { node: v }
                        };
                        self.agents[id].node = v;
                        self.agents[id].alive = false;
                        self.agents[id].death_cause = Some(cause);
                        self.record(GraphEvent::Destroyed {
                            step: self.step,
                            agent: id,
                            cause,
                        });
                        return true;
                    } else {
                        self.metrics.gray_hole_passes += 1;
                        self.record(GraphEvent::GrayHolePass {
                            step: self.step,
                            agent: id,
                            node: v,
                        });
                    }
                }

                self.agents[id].node = v;
                self.agents[id].own_safe_nodes.insert(v);
                self.agents[id].safe_nodes.insert(v);
                self.agents[id].safe_edges.insert(edge);
                self.agents[id]
                    .known_degrees
                    .insert(v, self.graph.degree(v));
                self.agents[id].port_targets.insert((u, port), v);
                self.agents[id]
                    .port_targets
                    .insert((v, link.reverse_port), u);
                self.agents[id]
                    .known_ports
                    .insert((u, port), PortMark::Safe);
                self.agents[id]
                    .known_ports
                    .insert((v, link.reverse_port), PortMark::Safe);

                if self.config.comm == CommModel::Whiteboard {
                    self.write_whiteboard_knowledge(id);
                    self.read_whiteboard(id);
                } else {
                    self.exchange_f2f_at(v);
                }

                self.record(GraphEvent::MoveSafe {
                    step: self.step,
                    agent: id,
                    from: u,
                    to: v,
                    port,
                });
                true
            }
        }
    }

    fn colocated_info(&self, id: usize) -> (usize, usize) {
        let u = self.agents[id].node;
        let mut rank = 0;
        let mut count = 0;
        for a in &self.agents {
            if a.node == u {
                count += 1;
                if a.id < id {
                    rank += 1;
                }
            }
        }
        (rank, count)
    }

    /// Synchronous round: all enabled agents observe, decide, then act.
    fn step_sync(&mut self) {
        self.apply_crashes();

        let occupied_nodes: BTreeSet<usize> = self
            .agents
            .iter()
            .filter(|a| a.is_enabled())
            .map(|a| a.node)
            .collect();
        for &u in &occupied_nodes {
            self.exchange_f2f_at(u);
        }
        for id in 0..self.agents.len() {
            if self.agents[id].is_enabled() && self.agents[id].is_honest() {
                self.read_whiteboard(id);
                self.observe_tokens(id);
                self.check_f2f_timeouts(id);
            }
        }

        let params = self.public_params();
        let mut honest_decisions: Vec<(usize, HonestAction)> = Vec::new();
        let mut byz_ids: Vec<usize> = Vec::new();

        for id in 0..self.agents.len() {
            if !self.agents[id].is_enabled() {
                continue;
            }
            if self.agents[id].is_byzantine() {
                byz_ids.push(id);
            } else {
                let (rank, count) = self.colocated_info(id);
                let view = self.build_local_view(id, rank, count);
                let action = decide_honest(&self.agents[id], &view, &params);
                honest_decisions.push((id, action));
            }
        }

        let mut any_progress = false;
        if matches!(self.config.policy, SchedulePolicy::Adversarial) {
            for &id in &byz_ids {
                self.execute_byzantine(id);
            }
        }
        for (id, action) in honest_decisions {
            if self.agents[id].is_enabled() {
                any_progress |= self.apply_honest_action(id, action);
            }
        }
        if !matches!(self.config.policy, SchedulePolicy::Adversarial) {
            for &id in &byz_ids {
                if self.agents[id].is_enabled() {
                    self.execute_byzantine(id);
                }
            }
        }

        self.step += 1;
        self.finish_sweep(any_progress);
    }

    fn finish_sweep(&mut self, progress: bool) {
        self.rounds += 1;
        if progress {
            self.quiescent_ticks = 0;
        } else {
            self.quiescent_ticks += 1;
        }
    }

    fn enabled_mask(&self) -> u64 {
        self.agents
            .iter()
            .filter(|a| a.is_enabled())
            .fold(0, |mask, a| mask | (1 << a.id))
    }

    fn pick_async_agent(&mut self) -> Option<usize> {
        let enabled: Vec<usize> = self
            .agents
            .iter()
            .filter(|a| self.sweep_pending & (1 << a.id) != 0)
            .map(|a| a.id)
            .collect();
        if enabled.is_empty() {
            return None;
        }

        match self.config.policy {
            SchedulePolicy::RoundRobin => {
                let k = self.agents.len();
                for off in 0..k {
                    let cand = (self.rr_cursor + off) % k;
                    if self.sweep_pending & (1 << cand) != 0 {
                        self.rr_cursor = (cand + 1) % k;
                        return Some(cand);
                    }
                }
                None
            }
            SchedulePolicy::Random { .. } => {
                let idx = (self.next_rand() as usize) % enabled.len();
                Some(enabled[idx])
            }
            SchedulePolicy::Adversarial => {
                let params = self.public_params();
                let mut best_id = enabled[0];
                let mut best_score: i64 = i64::MIN;

                for &id in &enabled {
                    let a = &self.agents[id];
                    let mut score: i64 = 0;
                    if Some(id) == self.last_agent && self.last_agent_streak >= 3 {
                        score -= 500;
                    }
                    if a.is_byzantine() {
                        score += if self.step.is_multiple_of(3) { 200 } else { -100 };
                    } else {
                        let (rank, count) = self.colocated_info(id);
                        let view = self.build_local_view(id, rank, count);
                        match decide_honest(a, &view, &params) {
                            HonestAction::Probe { .. } => score += 150,
                            HonestAction::TemporalDelay { .. } => score += 60,
                            HonestAction::MoveSafe { .. } => score += 90,
                            HonestAction::EnterGrayProbe
                            | HonestAction::StartSync
                            | HonestAction::FinishSync => score += 100,
                            HonestAction::Terminate { .. } => score += 40,
                            HonestAction::ProbeReturn { .. } => score += 20,
                            HonestAction::Wait => score -= 300,
                        }
                        score -= (a.wait_streak as i64).min(20) * 15;
                        score += (id as i64) * 3;
                    }
                    if score > best_score {
                        best_score = score;
                        best_id = id;
                    }
                }
                if Some(best_id) == self.last_agent {
                    self.last_agent_streak += 1;
                } else {
                    self.last_agent = Some(best_id);
                    self.last_agent_streak = 1;
                }
                Some(best_id)
            }
        }
    }

    /// Asynchronous atomic step: scheduler selects one enabled agent.
    fn step_async(&mut self) {
        self.apply_crashes();
        let enabled = self.enabled_mask();
        if self.sweep_pending == 0 {
            self.sweep_pending = enabled;
        } else {
            self.sweep_pending &= enabled;
        }

        if let Some(id) = self.pick_async_agent() {
            if self.agents[id].is_byzantine() {
                self.execute_byzantine(id);
            } else {
                let u = self.agents[id].node;
                self.exchange_f2f_at(u);
                if self.agents[id].is_enabled() {
                    self.read_whiteboard(id);
                    self.observe_tokens(id);

                    let (rank, count) = self.colocated_info(id);
                    let view = self.build_local_view(id, rank, count);
                    let params = self.public_params();
                    let action = decide_honest(&self.agents[id], &view, &params);
                    self.sweep_progress |= self.apply_honest_action(id, action);
                }
            }
            self.sweep_pending &= !(1 << id);
            self.sweep_pending &= self.enabled_mask();
        }

        self.step += 1;
        if self.sweep_pending == 0 {
            self.finish_sweep(self.sweep_progress);
            self.sweep_progress = false;
        }
    }

    fn evaluate_outcome(&mut self) {
        let mut true_holes: Vec<usize> = self.holes.iter().copied().collect();
        true_holes.sort_unstable();
        let mut true_bl: Vec<(usize, usize)> = self.black_links.iter().copied().collect();
        true_bl.sort_unstable();

        let mut any_honest_done = false;
        let mut any_false_report = false;
        for a in &self.agents {
            if !a.is_honest() || !a.alive || a.crashed {
                continue;
            }
            if a.mode == AgentMode::Done {
                any_honest_done = true;
                let mut rep_holes = a.known_holes.clone().unwrap_or_default();
                rep_holes.sort_unstable();
                let mut rep_bl = a.known_black_links.clone().unwrap_or_default();
                rep_bl.sort_unstable();
                let holes_ok = rep_holes == true_holes;
                let bl_ok = rep_bl == true_bl;
                if !(holes_ok && bl_ok) {
                    any_false_report = true;
                }
            }
        }

        if any_false_report {
            self.outcome = GraphOutcome::Failed;
            self.note = Some("honest survivor reported incorrect hole or black link".into());
            return;
        }

        let honest_alive = self
            .agents
            .iter()
            .filter(|a| a.is_honest() && a.alive && !a.crashed)
            .count();
        if honest_alive == 0 {
            self.outcome = GraphOutcome::Failed;
            self.note = Some("all honest agents were destroyed or crashed".into());
            return;
        }

        if any_honest_done {
            self.outcome = GraphOutcome::Solved;
            return;
        }

        let quiesce_limit = self
            .probe_timeout()
            .saturating_add(self.agents.len().max(6));
        if self.quiescent_ticks >= quiesce_limit {
            self.outcome = GraphOutcome::Incomplete;
            self.note =
                Some("quiescent: no surviving honest agent can reach remaining nodes".into());
        }
    }

    pub fn summary(&self) -> GraphBhsSummary {
        let mut discovered_holes = Vec::new();
        let mut discovered_black_links = Vec::new();
        for a in &self.agents {
            if a.is_honest() && a.alive && !a.crashed && a.mode == AgentMode::Done {
                if let Some(ref h) = a.known_holes {
                    discovered_holes = h.clone();
                }
                if let Some(ref bl) = a.known_black_links {
                    discovered_black_links = bl.clone();
                }
                break;
            }
        }
        discovered_holes.sort_unstable();
        discovered_black_links.sort_unstable();

        let honest_survivors = self
            .agents
            .iter()
            .filter(|a| a.is_honest() && a.alive && !a.crashed)
            .count();
        let honest_total = self.agents.iter().filter(|a| a.is_honest()).count();
        let honest_lost = honest_total.saturating_sub(honest_survivors);
        let moves: Vec<usize> = self.agents.iter().map(|a| a.moves).collect();
        let total_moves: usize = moves.iter().sum();
        let tokens_held: Vec<usize> = self.agents.iter().map(|a| a.tokens).collect();
        let tokens_at_nodes: Vec<usize> = (0..self.graph.nodes)
            .map(|u| self.node_tokens[u] + self.port_tokens[u].iter().sum::<usize>())
            .collect();

        GraphBhsSummary {
            algorithm: "graph_bhs",
            topology: self.config.topology.name(),
            nodes: self.graph.nodes,
            edges: self.graph.edges.len(),
            timing: self.config.timing,
            policy: self.config.policy.label(),
            placement: self.config.placement.label(),
            comm: self.config.comm.label(),
            node_memory: self.config.comm.node_memory_label(),
            node_ids: "labelled",
            knowledge: GraphKnowledge {
                n: self.graph.nodes,
                m: self.graph.edges.len(),
                k: self.agents.len(),
                expected_holes: self.holes.len(),
                expected_black_links: self.black_links.len(),
                fault_bound: self.config.effective_fault_bound(),
            },
            dynamics: self.config.dynamics.label(),
            hole_kind: self.config.hole_kind.label(),
            holes: self.config.holes.clone(),
            black_links: self.config.black_links.clone(),
            agents: self.config.agents,
            initial_positions: self.initial_positions.clone(),
            faults: FaultSummary {
                crash: self.config.crash.clone(),
                weak_byzantine: self.config.weak_byzantine.clone(),
                strong_byzantine: self.config.strong_byzantine.clone(),
            },
            outcome: self.outcome,
            complete: self.outcome == GraphOutcome::Solved,
            steps: self.step,
            rounds: self.rounds,
            total_moves,
            moves,
            alive: self.agents.iter().map(|a| a.alive).collect(),
            crashed: self.agents.iter().map(|a| a.crashed).collect(),
            honest_survivors,
            honest_lost,
            tokens_held,
            tokens_at_nodes,
            discovered_holes,
            discovered_black_links,
            metrics: self.metrics.clone(),
            dropped_events: self.dropped_events,
            note: self.note.clone(),
        }
    }

    pub fn run_file(&self) -> GraphBhsRunFile {
        GraphBhsRunFile {
            format: GRAPH_RUN_FORMAT,
            version: GRAPH_RUN_VERSION,
            config: self.config.clone(),
            summary: self.summary(),
            events: self.events.clone(),
        }
    }

    /// Execute one atomic step (one synchronous round or one asynchronous agent activation).
    pub fn step_once(&mut self) -> GraphOutcome {
        if self.outcome == GraphOutcome::Running {
            self.last_events.clear();
            match self.config.timing {
                Timing::Sync => self.step_sync(),
                Timing::Async => self.step_async(),
            }
            self.evaluate_outcome();
            if self.outcome == GraphOutcome::Running && self.step == MAX_GRAPH_STEPS {
                self.outcome = GraphOutcome::Incomplete;
                self.note = Some(format!("reached max_steps ({MAX_GRAPH_STEPS})"));
            }
        }
        self.outcome
    }

    /// Complete the current logical round.
    pub fn step_round(&mut self) -> GraphOutcome {
        let round = self.rounds;
        while self.outcome == GraphOutcome::Running && self.rounds == round {
            self.step_once();
        }
        self.outcome
    }

    /// Deterministic 2D layout in normalized `[-1.0, 1.0]` coordinates for each vertex.
    pub fn compute_layout(&self) -> Vec<[f64; 2]> {
        let n = self.graph.nodes;
        if n == 0 {
            return Vec::new();
        }
        match &self.config.topology {
            TopologySpec::Ring { .. } | TopologySpec::Complete { .. } => (0..n)
                .map(|i| {
                    let a = (i as f64) * std::f64::consts::TAU / (n as f64)
                        - std::f64::consts::FRAC_PI_2;
                    [0.88 * a.cos(), 0.88 * a.sin()]
                })
                .collect(),
            TopologySpec::Grid { rows, cols } => {
                let r_cnt = (*rows).max(1);
                let c_cnt = (*cols).max(1);
                (0..n)
                    .map(|i| {
                        let r = i / c_cnt;
                        let c = i % c_cnt;
                        let x = if c_cnt <= 1 {
                            0.0
                        } else {
                            -0.84 + 1.68 * (c as f64) / ((c_cnt - 1) as f64)
                        };
                        let y = if r_cnt <= 1 {
                            0.0
                        } else {
                            -0.80 + 1.60 * (r as f64) / ((r_cnt - 1) as f64)
                        };
                        [x, y]
                    })
                    .collect()
            }
            TopologySpec::Tree { .. } => {
                let mut depth = vec![usize::MAX; n];
                let mut levels: Vec<Vec<usize>> = Vec::new();
                let mut queue = VecDeque::new();
                depth[0] = 0;
                queue.push_back(0);
                while let Some(u) = queue.pop_front() {
                    let d = depth[u];
                    if levels.len() <= d {
                        levels.resize(d + 1, Vec::new());
                    }
                    levels[d].push(u);
                    for link in &self.graph.adj[u] {
                        if depth[link.neighbor] == usize::MAX {
                            depth[link.neighbor] = d + 1;
                            queue.push_back(link.neighbor);
                        }
                    }
                }
                let max_d = levels.len().saturating_sub(1).max(1);
                let mut pos = vec![[0.0, 0.0]; n];
                for (d, nodes) in levels.iter().enumerate() {
                    let y = if levels.len() <= 1 {
                        0.0
                    } else {
                        -0.82 + 1.64 * (d as f64) / (max_d as f64)
                    };
                    let m = nodes.len();
                    for (idx, &u) in nodes.iter().enumerate() {
                        let x = if m <= 1 {
                            0.0
                        } else {
                            -0.88 + 1.76 * ((idx as f64) + 0.5) / (m as f64)
                        };
                        pos[u] = [x, y];
                    }
                }
                pos
            }
            TopologySpec::Hypercube { dim } => {
                let d = (*dim).max(1);
                if d == 1 {
                    return vec![[-0.6, 0.0], [0.6, 0.0]];
                }
                if d == 2 {
                    return vec![[-0.62, -0.62], [0.62, -0.62], [-0.62, 0.62], [0.62, 0.62]];
                }
                if d == 3 {
                    // Clean nested-square Q3 projection
                    let outer = [[-0.82, -0.78], [0.82, -0.78], [-0.82, 0.78], [0.82, 0.78]];
                    let inner = [[-0.38, -0.36], [0.38, -0.36], [-0.38, 0.36], [0.38, 0.36]];
                    return (0..n)
                        .map(|v| {
                            let idx = v & 3;
                            if (v >> 2) & 1 == 0 {
                                outer[idx]
                            } else {
                                inner[idx]
                            }
                        })
                        .collect();
                }
                // General d >= 4: orthogonal-ish basis projection with distinct angles
                let basis: Vec<[f64; 2]> = (0..d)
                    .map(|k| {
                        let a = ((k as f64) + 0.28) * std::f64::consts::PI / (d as f64);
                        [a.cos(), a.sin()]
                    })
                    .collect();
                let mut pos: Vec<[f64; 2]> = (0..n)
                    .map(|v| {
                        let mut x = 0.0;
                        let mut y = 0.0;
                        for (k, b) in basis.iter().enumerate() {
                            let s = if (v >> k) & 1 == 1 { 1.0 } else { -1.0 };
                            x += s * b[0];
                            y += s * b[1];
                        }
                        [x, y]
                    })
                    .collect();
                normalize_layout(&mut pos);
                pos
            }
            TopologySpec::Arbitrary { .. } => {
                let mut pos: Vec<[f64; 2]> = (0..n)
                    .map(|i| {
                        let a = (i as f64) * std::f64::consts::TAU / (n as f64)
                            - std::f64::consts::FRAC_PI_2;
                        [0.82 * a.cos(), 0.82 * a.sin()]
                    })
                    .collect();
                // Deterministic Fruchterman-Reingold refinement
                let area = 4.0_f64;
                let k = (area / (n as f64)).sqrt();
                for iter in 0..48 {
                    let temp = 0.25 * (1.0 - (iter as f64) / 48.0);
                    let mut disp = vec![[0.0_f64, 0.0_f64]; n];
                    for i in 0..n {
                        for j in (i + 1)..n {
                            let dx = pos[i][0] - pos[j][0];
                            let dy = pos[i][1] - pos[j][1];
                            let dist = (dx * dx + dy * dy).sqrt().max(0.01);
                            let force = (k * k) / dist;
                            let fx = (dx / dist) * force;
                            let fy = (dy / dist) * force;
                            disp[i][0] += fx;
                            disp[i][1] += fy;
                            disp[j][0] -= fx;
                            disp[j][1] -= fy;
                        }
                    }
                    for &(u, v) in &self.graph.edges {
                        let dx = pos[u][0] - pos[v][0];
                        let dy = pos[u][1] - pos[v][1];
                        let dist = (dx * dx + dy * dy).sqrt().max(0.01);
                        let force = (dist * dist) / k;
                        let fx = (dx / dist) * force;
                        let fy = (dy / dist) * force;
                        disp[u][0] -= fx;
                        disp[u][1] -= fy;
                        disp[v][0] += fx;
                        disp[v][1] += fy;
                    }
                    for i in 0..n {
                        let d = (disp[i][0] * disp[i][0] + disp[i][1] * disp[i][1])
                            .sqrt()
                            .max(1e-6);
                        let step = d.min(temp);
                        pos[i][0] += (disp[i][0] / d) * step;
                        pos[i][1] += (disp[i][1] / d) * step;
                    }
                }
                normalize_layout(&mut pos);
                pos
            }
        }
    }

    /// Serialize full visual snapshot for WebAssembly UI consumers.
    pub fn edge_presence(&self, edge: usize, round: usize) -> Vec<bool> {
        if edge >= self.graph.edges.len() {
            return Vec::new();
        }
        let start = round.saturating_sub(8).min(MAX_GRAPH_STEPS);
        (0..PRESENCE_HORIZON)
            .map(|offset| self.edge_available_at(edge, start + offset))
            .collect()
    }

    pub fn snapshot_json(&self) -> String {
        self.snapshot_json_with_layout(&self.compute_layout())
    }

    pub fn snapshot_json_with_layout(&self, layout: &[[f64; 2]]) -> String {
        let n = self.graph.nodes;
        let window_start = self.rounds.saturating_sub(8);
        let hole_active = self.config.hole_kind.is_active_at(self.step);

        // Determine union of agent-known safe edges & nodes for UI classification
        let mut known_safe_nodes: BTreeSet<usize> = BTreeSet::new();
        let mut known_safe_edges: BTreeSet<(usize, usize)> = BTreeSet::new();
        let mut known_holes_union: BTreeSet<usize> = BTreeSet::new();
        let mut known_bl_union: BTreeSet<(usize, usize)> = BTreeSet::new();
        for a in &self.agents {
            if a.is_honest() {
                known_safe_nodes.extend(a.own_safe_nodes.iter().copied());
                known_safe_edges.extend(a.safe_edges.iter().copied());
                if let Some(ref hs) = a.known_holes {
                    known_holes_union.extend(hs.iter().copied());
                }
                if let Some(ref bls) = a.known_black_links {
                    known_bl_union.extend(bls.iter().copied());
                }
            }
        }
        for b in &self.boards {
            known_safe_edges.extend(b.safe_edges.iter().copied());
        }

        let edges: Vec<serde_json::Value> = self
            .graph
            .edges
            .iter()
            .enumerate()
            .map(|(eid, &(u, v))| {
                let (port_u, port_v) = self.graph.edge_ports[eid];
                let available = self.edge_available(eid);
                let canon = canonical_edge(u, v);
                let is_bl = self.black_links.contains(&canon);
                let pu = self.boards[u]
                    .ports
                    .get(port_u)
                    .copied()
                    .unwrap_or(PortMark::Unexplored);
                let pv = self.boards[v]
                    .ports
                    .get(port_v)
                    .copied()
                    .unwrap_or(PortMark::Unexplored);
                let state = if known_bl_union.contains(&canon)
                    || known_holes_union.contains(&u)
                    || known_holes_union.contains(&v)
                {
                    "dangerous"
                } else if matches!(pu, PortMark::Active { .. } | PortMark::GrayActive { .. })
                    || matches!(pv, PortMark::Active { .. } | PortMark::GrayActive { .. })
                {
                    "suspected"
                } else if known_safe_edges.contains(&canon)
                    || (matches!(pu, PortMark::Safe) && matches!(pv, PortMark::Safe))
                {
                    "safe"
                } else {
                    "unknown"
                };
                let presence = (self.graph.edges.len() <= 256
                    && self.config.dynamics != Dynamics::Static)
                    .then(|| self.edge_presence(eid, self.rounds));
                serde_json::json!({
                    "id": eid,
                    "u": u,
                    "v": v,
                    "port_u": port_u,
                    "port_v": port_v,
                    "available": available,
                    "black_link": is_bl,
                    "state": state,
                    "presence": presence,
                })
            })
            .collect();

        let agents: Vec<serde_json::Value> = self
            .agents
            .iter()
            .map(|a| {
                let role_label = match a.role {
                    FaultRole::Honest => "honest",
                    FaultRole::Crash { .. } => "crash",
                    FaultRole::WeakByzantine => "weak_byzantine",
                    FaultRole::StrongByzantine => "strong_byzantine",
                };
                serde_json::json!({
                    "id": a.id,
                    "role": role_label,
                    "byzantine": a.is_byzantine(),
                    "strong_byzantine": matches!(a.role, FaultRole::StrongByzantine),
                    "crash_role": matches!(a.role, FaultRole::Crash { .. }),
                    "node": a.node,
                    "alive": a.alive,
                    "crashed": a.crashed,
                    "death_cause": a.death_cause,
                    "mode": a.mode,
                    "tokens": a.tokens,
                    "moves": a.moves,
                    "own_safe_nodes": a.own_safe_nodes.iter().copied().collect::<Vec<_>>(),
                    "safe_nodes": a.safe_nodes.iter().copied().collect::<Vec<_>>(),
                    "safe_edges": a.safe_edges.iter().copied().collect::<Vec<_>>(),
                    "suspected_gray": a.suspected_gray.iter().copied().collect::<Vec<_>>(),
                    "known_holes": a.known_holes,
                    "known_black_links": a.known_black_links,
                    "wait_streak": a.wait_streak,
                })
            })
            .collect();

        let boards: Vec<serde_json::Value> = self
            .boards
            .iter()
            .enumerate()
            .map(|(u, b)| {
                serde_json::json!({
                    "node": u,
                    "ports": b.ports,
                    "safe_nodes": b.safe_nodes.iter().copied().collect::<Vec<_>>(),
                    "safe_edges": b.safe_edges.iter().copied().collect::<Vec<_>>(),
                    "note": b.note,
                    "version": b.version,
                    "node_tokens": self.node_tokens[u],
                    "port_tokens": self.port_tokens[u],
                })
            })
            .collect();

        let visited: Vec<bool> = (0..n).map(|u| known_safe_nodes.contains(&u)).collect();
        let recent_start = self.events.len().saturating_sub(150);

        serde_json::json!({
            "config": self.config,
            "topology": self.config.topology.name(),
            "nodes": n,
            "edges": edges,
            "layout": layout,
            "visited": visited,
            "step": self.step,
            "rounds": self.rounds,
            "outcome": self.outcome,
            "note": self.note,
            "holes": self.holes.iter().copied().collect::<Vec<_>>(),
            "black_links": self.black_links.iter().copied().collect::<Vec<_>>(),
            "hole_active": hole_active,
            "presence_window_start": window_start,
            "initial_positions": self.initial_positions,
            "agents": agents,
            "boards": boards,
            "port_tokens": self.port_tokens,
            "node_tokens": self.node_tokens,
            "metrics": self.metrics,
            "events": &self.events[recent_start..],
            "last_events": self.last_events,
            "summary": self.summary(),
        })
        .to_string()
    }
}

fn normalize_layout(pos: &mut [[f64; 2]]) {
    if pos.is_empty() {
        return;
    }
    let (mut min_x, mut max_x) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut min_y, mut max_y) = (f64::INFINITY, f64::NEG_INFINITY);
    for p in pos.iter() {
        min_x = min_x.min(p[0]);
        max_x = max_x.max(p[0]);
        min_y = min_y.min(p[1]);
        max_y = max_y.max(p[1]);
    }
    let span_x = (max_x - min_x).max(1e-6);
    let span_y = (max_y - min_y).max(1e-6);
    let cx = (min_x + max_x) / 2.0;
    let cy = (min_y + max_y) / 2.0;
    let scale = 1.72 / span_x.max(span_y);
    for p in pos.iter_mut() {
        p[0] = (p[0] - cx) * scale;
        p[1] = (p[1] - cy) * scale;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_cfg(topology: TopologySpec, holes: Vec<usize>, agents: usize) -> GraphBhsConfig {
        GraphBhsConfig {
            topology,
            agents,
            timing: Timing::Async,
            policy: SchedulePolicy::RoundRobin,
            placement: Placement::Rooted { home: 0 },
            comm: CommModel::Whiteboard,
            tokens_per_agent: 2,
            hole_kind: HoleKind::Black,
            holes,
            black_links: Vec::new(),
            crash: Vec::new(),
            weak_byzantine: Vec::new(),
            strong_byzantine: Vec::new(),
            fault_bound: None,
            dynamics: Dynamics::Static,
        }
    }

    // --- S#32: Topologies (ring, tree, grid, complete, hypercube, arbitrary) ---

    #[test]
    fn s32_topology_ring_solves() {
        let mut sim =
            GraphBhsSim::new(base_cfg(TopologySpec::Ring { nodes: 8 }, vec![4], 2)).unwrap();
        assert_eq!(sim.run(2_000), GraphOutcome::Solved);
        let s = sim.summary();
        assert_eq!(s.discovered_holes, vec![4]);
        assert!(s.honest_survivors >= 1);
    }

    #[test]
    fn s32_topology_tree_leaf_hole_solves_and_internal_hole_is_rejected() {
        let mut sim_leaf = GraphBhsSim::new(base_cfg(
            TopologySpec::Tree {
                nodes: 7,
                branching: 2,
            },
            vec![6],
            2,
        ))
        .unwrap();
        assert_eq!(sim_leaf.run(2_000), GraphOutcome::Solved);
        assert_eq!(sim_leaf.summary().discovered_holes, vec![6]);

        let err = GraphBhsSim::new(base_cfg(
            TopologySpec::Tree {
                nodes: 7,
                branching: 2,
            },
            vec![1],
            2,
        ))
        .unwrap_err();
        assert!(err.contains("remain connected"));
    }

    #[test]
    fn s32_topology_grid_solves() {
        let mut sim = GraphBhsSim::new(base_cfg(
            TopologySpec::Grid { rows: 3, cols: 3 },
            vec![4],
            4,
        ))
        .unwrap();
        assert_eq!(sim.run(5_000), GraphOutcome::Solved);
        assert_eq!(sim.summary().discovered_holes, vec![4]);
        assert_eq!(sim.graph.nodes, 9);
        assert_eq!(sim.graph.edges.len(), 12);
    }

    #[test]
    fn s32_topology_complete_solves() {
        let mut sim =
            GraphBhsSim::new(base_cfg(TopologySpec::Complete { nodes: 6 }, vec![5], 3)).unwrap();
        assert_eq!(sim.run(5_000), GraphOutcome::Solved);
        assert_eq!(sim.summary().discovered_holes, vec![5]);
        assert_eq!(sim.graph.edges.len(), 15);
    }

    #[test]
    fn s32_topology_hypercube_solves() {
        let mut sim =
            GraphBhsSim::new(base_cfg(TopologySpec::Hypercube { dim: 3 }, vec![7], 4)).unwrap();
        assert_eq!(sim.run(5_000), GraphOutcome::Solved);
        assert_eq!(sim.summary().discovered_holes, vec![7]);
        assert_eq!(sim.graph.nodes, 8);
        assert_eq!(sim.graph.edges.len(), 12);
    }

    #[test]
    fn s32_topology_arbitrary_custom_edges_solves() {
        let edges = vec![
            (0, 1),
            (1, 2),
            (2, 0),
            (3, 4),
            (4, 5),
            (5, 3),
            (0, 3),
            (1, 4),
            (2, 5),
        ];
        let mut sim = GraphBhsSim::new(base_cfg(
            TopologySpec::Arbitrary { nodes: 6, edges },
            vec![5],
            4,
        ))
        .unwrap();
        assert_eq!(sim.run(5_000), GraphOutcome::Solved);
        assert_eq!(sim.summary().discovered_holes, vec![5]);
    }

    #[test]
    fn s32_decisions_blind_to_unvisited_holes() {
        let mut s1 =
            GraphBhsSim::new(base_cfg(TopologySpec::Ring { nodes: 8 }, vec![4], 2)).unwrap();
        let mut s2 =
            GraphBhsSim::new(base_cfg(TopologySpec::Ring { nodes: 8 }, vec![5], 2)).unwrap();
        for _ in 0..8 {
            s1.step_async();
            s2.step_async();
        }
        assert_eq!(s1.events, s2.events);
    }

    // --- S#33: Timing (sync, async) + Policies (round-robin, random, adversarial) + Placement ---

    #[test]
    fn s33_sync_and_async_all_policies_solve() {
        for timing in [Timing::Sync, Timing::Async] {
            for policy in [
                SchedulePolicy::RoundRobin,
                SchedulePolicy::Random { seed: 42 },
                SchedulePolicy::Adversarial,
            ] {
                let mut cfg = base_cfg(TopologySpec::Grid { rows: 3, cols: 3 }, vec![8], 4);
                cfg.timing = timing;
                cfg.policy = policy;
                let mut sim = GraphBhsSim::new(cfg).unwrap();
                assert_eq!(
                    sim.run(5_000),
                    GraphOutcome::Solved,
                    "failed for timing={timing:?}, policy={policy:?}"
                );
                assert_eq!(sim.summary().discovered_holes, vec![8]);
            }
        }
    }

    #[test]
    fn s33_dispersed_and_explicit_placements_solve() {
        let mut cfg_disp = base_cfg(TopologySpec::Hypercube { dim: 3 }, vec![5], 4);
        cfg_disp.placement = Placement::Dispersed;
        cfg_disp.policy = SchedulePolicy::Adversarial;
        let mut sim_disp = GraphBhsSim::new(cfg_disp).unwrap();
        let uniq: BTreeSet<usize> = sim_disp.initial_positions.iter().copied().collect();
        assert_eq!(uniq.len(), 4);
        assert_eq!(sim_disp.run(5_000), GraphOutcome::Solved);
        assert_eq!(sim_disp.summary().discovered_holes, vec![5]);

        let mut cfg_exp = base_cfg(TopologySpec::Ring { nodes: 8 }, vec![3], 3);
        cfg_exp.placement = Placement::Explicit {
            positions: vec![0, 5, 7],
        };
        let mut sim_exp = GraphBhsSim::new(cfg_exp).unwrap();
        assert_eq!(sim_exp.initial_positions, vec![0, 5, 7]);
        assert_eq!(sim_exp.run(5_000), GraphOutcome::Solved);
        assert_eq!(sim_exp.summary().discovered_holes, vec![3]);
    }

    // --- S#34: Communication models (whiteboard, f2f/local zero-node-memory, tokens) ---

    #[test]
    fn s34_f2f_zero_node_memory_solves() {
        let mut cfg = base_cfg(TopologySpec::Ring { nodes: 6 }, vec![3], 3);
        cfg.comm = CommModel::F2f;
        cfg.placement = Placement::Rooted { home: 0 };
        let mut sim = GraphBhsSim::new(cfg).unwrap();
        let out = sim.run(5_000);
        let s = sim.summary();
        assert_eq!(out, GraphOutcome::Solved, "summary={s:?}");
        assert_eq!(s.comm, "f2f");
        assert_eq!(s.node_memory, "none");
        assert_eq!(s.metrics.whiteboard_writes, 0);
        assert_eq!(s.metrics.token_placements, 0);
        assert!(s.metrics.f2f_exchanges > 0);
        assert_eq!(s.discovered_holes, vec![3]);

        let mut cfg_grid = base_cfg(TopologySpec::Grid { rows: 2, cols: 3 }, vec![5], 4);
        cfg_grid.comm = CommModel::F2f;
        cfg_grid.placement = Placement::Dispersed;
        let mut sim_grid = GraphBhsSim::new(cfg_grid).unwrap();
        assert_eq!(sim_grid.run(5_000), GraphOutcome::Solved);
        assert_eq!(sim_grid.summary().metrics.whiteboard_writes, 0);
        assert_eq!(sim_grid.summary().discovered_holes, vec![5]);
    }

    #[test]
    fn s34_tokens_model_conserves_pebbles_and_solves() {
        let mut cfg = base_cfg(TopologySpec::Ring { nodes: 8 }, vec![4], 3);
        cfg.comm = CommModel::Tokens;
        cfg.tokens_per_agent = 2;
        let mut sim = GraphBhsSim::new(cfg).unwrap();
        let out = sim.run(5_000);
        let s = sim.summary();
        assert_eq!(out, GraphOutcome::Solved, "summary={s:?}");
        assert_eq!(s.comm, "tokens");
        assert_eq!(s.metrics.whiteboard_writes, 0);
        assert!(s.metrics.token_placements > 0);
        assert!(s.metrics.token_pickups > 0);
        assert_eq!(s.discovered_holes, vec![4]);
        if s.honest_lost > 0 {
            let total_on_nodes: usize = s.tokens_at_nodes.iter().sum();
            assert!(total_on_nodes >= 1);
        }
    }

    // --- S#35: Faults (crash, weak-byzantine, strong-byzantine) & Hazards (gray, multiple, black-link) ---

    #[test]
    fn s35_crash_faults_tolerated() {
        let mut cfg = base_cfg(TopologySpec::Grid { rows: 3, cols: 3 }, vec![4], 5);
        cfg.crash = vec![CrashSpec {
            agent: 0,
            at_step: 2,
        }];
        let mut sim = GraphBhsSim::new(cfg).unwrap();
        let out = sim.run(5_000);
        let s = sim.summary();
        assert_eq!(out, GraphOutcome::Solved, "summary={s:?}");
        assert!(s.crashed[0]);
        assert!(!s.alive[0]);
        assert_eq!(s.discovered_holes, vec![4]);
    }

    #[test]
    fn s35_weak_and_strong_byzantine_agents_log_lies_and_forged_ids() {
        let mut cfg_w = base_cfg(TopologySpec::Grid { rows: 3, cols: 3 }, vec![8], 5);
        cfg_w.weak_byzantine = vec![4];
        let mut sim_w = GraphBhsSim::new(cfg_w).unwrap();
        assert_eq!(sim_w.run(5_000), GraphOutcome::Solved);
        let sw = sim_w.summary();
        assert!(sw.metrics.byzantine_lies > 0);
        assert_eq!(sw.metrics.forged_id_events, 0);
        assert_eq!(sw.discovered_holes, vec![8]);

        let mut cfg_s = base_cfg(TopologySpec::Grid { rows: 3, cols: 3 }, vec![8], 5);
        cfg_s.strong_byzantine = vec![4];
        let mut sim_s = GraphBhsSim::new(cfg_s).unwrap();
        assert_eq!(sim_s.run(5_000), GraphOutcome::Solved);
        let ss = sim_s.summary();
        assert!(ss.metrics.byzantine_lies > 0);
        assert!(ss.metrics.forged_id_events > 0);
        assert!(ss.metrics.arbitrary_moves > 0);
        assert_eq!(ss.discovered_holes, vec![8]);
    }

    #[test]
    fn s35_intermittent_gray_hole_requires_a_certificate() {
        let mut cfg = base_cfg(TopologySpec::Ring { nodes: 6 }, vec![3], 4);
        cfg.timing = Timing::Sync;
        cfg.hole_kind = HoleKind::Gray {
            period: 2,
            active_phase: 1,
            pattern: Some(vec![false, true]),
        };
        let mut sim = GraphBhsSim::new(cfg).unwrap();
        assert_no_false_report(&mut sim, 160);
        assert_eq!(sim.summary().hole_kind, "gray");
        assert!(sim.metrics.gray_hole_absorptions > 0);
    }

    #[test]
    fn s35_multiple_holes_solved_on_2_connected_graphs() {
        let cfg = base_cfg(TopologySpec::Hypercube { dim: 3 }, vec![3, 6], 6);
        let mut sim = GraphBhsSim::new(cfg).unwrap();
        assert_eq!(sim.run(5_000), GraphOutcome::Solved);
        assert_eq!(sim.summary().discovered_holes, vec![3, 6]);
    }

    #[test]
    fn s35_black_link_detected_and_solved() {
        // Distant black link deduced cleanly via safe edges
        let mut cfg = base_cfg(TopologySpec::Ring { nodes: 6 }, vec![], 3);
        cfg.black_links = vec![(2, 3)];
        let mut sim = GraphBhsSim::new(cfg).unwrap();
        assert_eq!(sim.run(5_000), GraphOutcome::Solved);
        assert_eq!(sim.summary().discovered_black_links, vec![(2, 3)]);

        // Adjacent black link right at homebase triggers real black-link absorption AND solves
        let mut cfg_adj = base_cfg(TopologySpec::Ring { nodes: 6 }, vec![], 3);
        cfg_adj.black_links = vec![(0, 1)];
        let mut sim_adj = GraphBhsSim::new(cfg_adj).unwrap();
        assert_eq!(sim_adj.run(5_000), GraphOutcome::Solved);
        let s = sim_adj.summary();
        assert_eq!(s.discovered_black_links, vec![(0, 1)]);
        assert!(s.metrics.black_link_absorptions >= 1);
    }

    // --- S#36: Temporal dynamics (static, 1-interval, periodic:K) ---

    #[test]
    fn s36_temporal_ring_one_interval_and_periodic() {
        let mut cfg_1 = base_cfg(TopologySpec::Ring { nodes: 8 }, vec![4], 2);
        cfg_1.dynamics = Dynamics::OneInterval;
        let mut sim_1 = GraphBhsSim::new(cfg_1).unwrap();
        assert_eq!(sim_1.run(5_000), GraphOutcome::Solved);
        assert_eq!(sim_1.summary().discovered_holes, vec![4]);
        assert_eq!(
            sim_1.summary().dynamics,
            "1-interval (rotating single edge)"
        );

        let mut cfg_p = base_cfg(TopologySpec::Ring { nodes: 8 }, vec![4], 2);
        cfg_p.dynamics = Dynamics::Periodic { period: 3 };
        let mut sim_p = GraphBhsSim::new(cfg_p).unwrap();
        assert_eq!(sim_p.run(5_000), GraphOutcome::Solved);
        let sp = sim_p.summary();
        assert_eq!(sp.discovered_holes, vec![4]);
        assert!(sp.metrics.temporal_delays > 0);
    }

    #[test]
    fn s36_temporal_general_graphs_grid_and_hypercube() {
        let mut cfg_g = base_cfg(TopologySpec::Grid { rows: 3, cols: 3 }, vec![4], 4);
        cfg_g.dynamics = Dynamics::OneInterval;
        cfg_g.placement = Placement::Dispersed;
        cfg_g.policy = SchedulePolicy::Adversarial;
        let mut sim_g = GraphBhsSim::new(cfg_g).unwrap();
        assert_eq!(sim_g.run(10_000), GraphOutcome::Solved);
        assert_eq!(sim_g.summary().discovered_holes, vec![4]);

        let mut cfg_h = base_cfg(TopologySpec::Hypercube { dim: 3 }, vec![7], 5);
        cfg_h.dynamics = Dynamics::Periodic { period: 2 };
        cfg_h.comm = CommModel::Tokens;
        let mut sim_h = GraphBhsSim::new(cfg_h).unwrap();
        assert_eq!(sim_h.run(10_000), GraphOutcome::Solved);
        let sh = sim_h.summary();
        assert_eq!(sh.discovered_holes, vec![7]);
        assert!(sh.metrics.temporal_delays > 0);
        assert!(sh.metrics.token_placements > 0);
    }

    #[test]
    fn s36_one_interval_snapshot_always_connected() {
        let specs = [
            TopologySpec::Ring { nodes: 8 },
            TopologySpec::Grid { rows: 3, cols: 3 },
            TopologySpec::Hypercube { dim: 3 },
            TopologySpec::Complete { nodes: 5 },
            TopologySpec::Tree {
                nodes: 7,
                branching: 2,
            },
        ];
        for spec in specs {
            let g = Graph::from_topology(&spec).unwrap();
            for step in 0..20 {
                // Check BFS reachability using only available edges at `step`.
                let mut seen = vec![false; g.nodes];
                let mut q = VecDeque::new();
                seen[0] = true;
                q.push_back(0);
                let mut count = 1;
                while let Some(u) = q.pop_front() {
                    for link in &g.adj[u] {
                        if g.edge_available(link.edge_id, step, Dynamics::OneInterval)
                            && !seen[link.neighbor]
                        {
                            seen[link.neighbor] = true;
                            count += 1;
                            q.push_back(link.neighbor);
                        }
                    }
                }
                assert_eq!(
                    count,
                    g.nodes,
                    "1-interval snapshot disconnected at step {step} for {}",
                    spec.name()
                );
            }
        }
    }

    fn assert_no_false_report(sim: &mut GraphBhsSim, steps: usize) {
        sim.run(steps);
        assert_ne!(
            sim.note.as_deref(),
            Some("honest survivor reported incorrect hole or black link"),
            "{:?}",
            sim.summary(),
        );
        for a in sim
            .agents
            .iter()
            .filter(|a| a.is_honest() && a.mode == AgentMode::Done)
        {
            assert_eq!(
                a.known_holes,
                Some(sim.config.holes.clone()),
                "{:?}",
                sim.config
            );
            assert_eq!(
                a.known_black_links,
                Some(sim.config.black_links.clone()),
                "{:?}",
                sim.config
            );
        }
    }

    #[test]
    fn ambiguous_black_link_matching_never_reports_a_non_edge() {
        // Both 0-2 / 1-3 and 0-3 / 1-2 fit these observed degrees.
        let safe_edges = BTreeSet::from([(0, 1), (2, 3)]);
        let degrees = BTreeMap::from([(0, 2), (1, 2), (2, 2), (3, 2)]);
        assert_eq!(
            deduce_black_links(
                4,
                4,
                2,
                &BTreeSet::from([0, 1, 2, 3]),
                &safe_edges,
                &degrees
            ),
            None
        );
        for comm in [CommModel::Whiteboard, CommModel::F2f, CommModel::Tokens] {
            for timing in [Timing::Sync, Timing::Async] {
                let mut cfg = base_cfg(TopologySpec::Grid { rows: 3, cols: 3 }, vec![], 4);
                cfg.black_links = vec![(0, 3), (1, 2)];
                cfg.placement = Placement::Rooted { home: 4 };
                cfg.timing = timing;
                cfg.comm = comm;
                let mut sim = GraphBhsSim::new(cfg).unwrap();
                assert_no_false_report(&mut sim, 150);
            }
        }
    }

    #[test]
    fn gray_hole_ring_audit_cases_report_only_corroborated_nodes() {
        for (hole, agents, period, comm) in [
            (3, 5, 2, CommModel::Whiteboard),
            (2, 4, 3, CommModel::Whiteboard),
            (2, 4, 3, CommModel::Tokens),
            (2, 4, 3, CommModel::F2f),
        ] {
            let mut cfg = base_cfg(TopologySpec::Ring { nodes: 7 }, vec![hole], agents);
            cfg.timing = Timing::Sync;
            cfg.comm = comm;
            cfg.hole_kind = HoleKind::Gray {
                period,
                active_phase: 1,
                pattern: None,
            };
            let mut sim = GraphBhsSim::new(cfg).unwrap();
            assert_no_false_report(&mut sim, 200);
            assert!(sim.metrics.gray_hole_absorptions > 0);
        }
    }

    #[test]
    fn gray_unvisited_complement_is_not_evidence() {
        let mut cfg = base_cfg(TopologySpec::Ring { nodes: 7 }, vec![3], 5);
        cfg.timing = Timing::Sync;
        cfg.hole_kind = HoleKind::Gray {
            period: 2,
            active_phase: 1,
            pattern: None,
        };
        let mut sim = GraphBhsSim::new(cfg).unwrap();
        let agent = &mut sim.agents[0];
        agent.safe_nodes.extend(0..6);
        for n in 0..6 {
            agent.known_degrees.insert(n, 2);
            agent.known_ports.insert((n, 0), PortMark::Safe);
            agent.known_ports.insert((n, 1), PortMark::Active { by: 1 });
        }
        let view = sim.build_local_view(0, 0, 5);
        assert!(!matches!(
            decide_honest(&sim.agents[0], &view, &sim.public_params()),
            HonestAction::Terminate { .. }
        ));
    }

    #[test]
    fn gray_death_on_return_implicates_both_endpoints_until_corroborated() {
        for comm in [CommModel::Whiteboard, CommModel::Tokens, CommModel::F2f] {
            let mut cfg = base_cfg(TopologySpec::Ring { nodes: 7 }, vec![2], 4);
            cfg.timing = Timing::Sync;
            cfg.comm = comm;
            cfg.hole_kind = HoleKind::Gray {
                period: 3,
                active_phase: 1,
                pattern: None,
            };
            let mut sim = GraphBhsSim::new(cfg).unwrap();
            sim.agents[0].node = 2;
            sim.agents[1].node = 2;
            sim.agents[2].node = 3;
            sim.agents[3].node = 3;
            // These labels could have been mapped by successful dormant visits.
            for id in 0..4 {
                let origin = sim.agents[id].node;
                sim.agents[id].port_targets.insert((origin, 1), origin - 1);
            }
            sim.step = 2;
            sim.apply_honest_action(
                0,
                HonestAction::Probe {
                    port: 1,
                    is_gray_probe: true,
                },
            );
            sim.step = 3;
            sim.apply_honest_action(0, HonestAction::ProbeReturn { port: 0 });
            sim.apply_honest_action(
                2,
                HonestAction::Probe {
                    port: 1,
                    is_gray_probe: true,
                },
            );
            assert!(matches!(
                sim.agents[0].death_cause,
                Some(DeathCause::GrayHole { node: 2, .. })
            ));
            assert!(!sim.agents[2].alive);
            for step in 3..=8 {
                sim.step = step;
                for id in [1, 3] {
                    sim.read_whiteboard(id);
                    sim.observe_tokens(id);
                    sim.check_f2f_timeouts(id);
                }
            }
            assert_eq!(sim.agents[1].gray_failed_pairs, BTreeSet::from([(1, 2)]));
            assert!(sim.agents[1].suspected_gray.is_empty());
            assert_eq!(sim.agents[3].gray_failed_pairs, BTreeSet::from([(2, 3)]));
            sim.write_whiteboard_knowledge(3);
            sim.agents[1].node = 3;
            sim.read_whiteboard(1);
            sim.exchange_f2f_at(3);
            assert_eq!(sim.agents[1].suspected_gray, BTreeSet::from([2]));
            let view = sim.build_local_view(1, 0, 2);
            let action = decide_honest(&sim.agents[1], &view, &sim.public_params());
            assert_eq!(
                action,
                HonestAction::Terminate {
                    holes: vec![2],
                    black_links: vec![]
                }
            );
            sim.apply_honest_action(1, action);
            sim.agents[3].own_safe_nodes.insert(2); // A previous dormant visit.
            sim.exchange_f2f_at(3);
            if comm != CommModel::Whiteboard {
                assert_eq!(sim.agents[3].mode, AgentMode::Done);
                assert_eq!(sim.agents[3].known_holes, Some(vec![2]));
                assert_eq!(sim.agents[3].known_black_links, Some(vec![]));
            }
        }
    }

    #[test]
    fn tokens_use_local_continuous_observations() {
        let mut cfg = base_cfg(TopologySpec::Ring { nodes: 7 }, vec![2], 4);
        cfg.timing = Timing::Sync;
        cfg.comm = CommModel::Tokens;
        cfg.hole_kind = HoleKind::Gray {
            period: 3,
            active_phase: 1,
            pattern: None,
        };
        let mut sim = GraphBhsSim::new(cfg).unwrap();
        sim.agents[1].node = 1;
        sim.agents[1].port_targets.insert((1, 0), 2);
        sim.agents[0].alive = false;
        sim.port_tokens[1][0] = 1;
        sim.observe_tokens(1);
        assert!(sim.agents[1].gray_failed_pairs.is_empty());
        sim.step = 10;
        sim.observe_tokens(1);
        assert!(
            sim.agents[1].gray_failed_pairs.is_empty(),
            "a gap resets the local clock"
        );
        for step in 11..=14 {
            sim.step = step;
            sim.observe_tokens(1);
        }
        assert_eq!(sim.agents[1].gray_failed_pairs, BTreeSet::from([(1, 2)]));
        assert!(sim.agents[1].suspected_gray.is_empty());
    }

    #[test]
    fn atomic_answers_reject_incomplete_hazard_sets() {
        for comm in [CommModel::F2f, CommModel::Tokens] {
            let mut cfg = base_cfg(TopologySpec::Ring { nodes: 7 }, vec![2], 4);
            cfg.comm = comm;
            let mut sim = GraphBhsSim::new(cfg).unwrap();
            sim.agents[0].known_holes = Some(vec![]);
            sim.agents[0].known_black_links = Some(vec![]);
            sim.agents[1].known_holes = Some(vec![2]);
            sim.exchange_f2f_at(0);
            assert_eq!(sim.agents[2].mode, AgentMode::Explore);
            assert_eq!(sim.agents[2].known_holes, None);
            sim.agents[1].known_black_links = Some(vec![]);
            sim.exchange_f2f_at(0);
            assert_eq!(sim.agents[2].mode, AgentMode::Done);
            assert_eq!(sim.agents[2].known_holes, Some(vec![2]));
            assert_eq!(sim.agents[2].known_black_links, Some(vec![]));
        }
    }

    #[test]
    fn periodic_async_edges_advance_after_full_sweeps() {
        let mut cfg = base_cfg(TopologySpec::Ring { nodes: 6 }, vec![3], 2);
        cfg.dynamics = Dynamics::Periodic { period: 2 };
        let mut sim = GraphBhsSim::new(cfg).unwrap();
        let initial = sim.edge_available(0);
        sim.step_once();
        assert_eq!(sim.rounds, 0);
        assert_eq!(sim.edge_available(0), initial);
        sim.step_round();
        assert_eq!((sim.step, sim.rounds), (2, 1));
        assert_ne!(sim.edge_available(0), initial);
        assert_no_false_report(&mut sim, 20_000);
        assert!(sim.step < 100, "{:?}", sim.summary());
        assert!(sim.metrics.temporal_delays < 100);
    }

    #[test]
    fn temporal_delay_only_sweep_counts_toward_quiescence() {
        let mut cfg = base_cfg(TopologySpec::Ring { nodes: 6 }, vec![3], 2);
        cfg.dynamics = Dynamics::Periodic { period: 2 };
        let mut sim = GraphBhsSim::new(cfg).unwrap();
        for agent in &mut sim.agents {
            agent.node = 1;
            agent.mode = AgentMode::ProbeReturn {
                return_port: 1,
                from_node: 0,
                probed_port: 0,
                is_gray_probe: false,
            };
        }
        sim.step_once();
        assert_eq!(sim.quiescent_ticks, 0);
        sim.step_once();
        assert_eq!(sim.metrics.temporal_delays, 2);
        assert_eq!(sim.quiescent_ticks, 1);
        sim.step_round();
        assert_eq!(sim.quiescent_ticks, 0);
    }

    #[test]
    fn async_f2f_never_ages_a_missing_probe() {
        let mut cfg = base_cfg(TopologySpec::Ring { nodes: 7 }, vec![3], 3);
        cfg.comm = CommModel::F2f;
        let mut sim = GraphBhsSim::new(cfg).unwrap();
        sim.agents[1].f2f_active_probes.insert(
            (0, 0),
            WitnessedProbe {
                by: 0,
                target: None,
                started: 0,
            },
        );
        sim.step = 100;
        sim.check_f2f_timeouts(1);
        assert!(sim.agents[1].f2f_active_probes.contains_key(&(0, 0)));
        assert!(sim.agents[1].known_ports.is_empty());
    }

    #[test]
    fn f2f_quorum_counts_distinct_claimed_ids_and_rank_includes_faults() {
        for strong in [false, true] {
            let mut cfg = base_cfg(TopologySpec::Ring { nodes: 7 }, vec![1], 4);
            cfg.comm = CommModel::F2f;
            cfg.crash = vec![CrashSpec {
                agent: 0,
                at_step: 0,
            }];
            if strong {
                cfg.strong_byzantine = vec![1];
            } else {
                cfg.weak_byzantine = vec![1];
            }
            let mut sim = GraphBhsSim::new(cfg).unwrap();
            sim.apply_crashes();
            assert_eq!(sim.colocated_info(2), (2, 4));
            sim.exchange_f2f_at(0);
            assert_eq!(sim.agents[2].safe_nodes.contains(&1), strong);
            assert!(!sim.agents[2].own_safe_nodes.contains(&1));
            assert_eq!(sim.metrics.forged_id_events, usize::from(strong));
        }
    }

    #[test]
    fn graph_fuzz_grid_has_zero_false_hazard_reports() {
        let topologies = [
            TopologySpec::Ring { nodes: 7 },
            TopologySpec::Tree {
                nodes: 7,
                branching: 2,
            },
            TopologySpec::Grid { rows: 3, cols: 3 },
            TopologySpec::Complete { nodes: 5 },
            TopologySpec::Hypercube { dim: 3 },
            TopologySpec::Arbitrary {
                nodes: 5,
                edges: vec![(0, 1), (1, 2), (2, 3), (3, 4), (4, 0), (0, 2)],
            },
        ];
        let mut checked = 0;
        for topology in topologies {
            let graph = Graph::from_topology(&topology).unwrap();
            let mut hazards: Vec<_> = (1..graph.nodes)
                .flat_map(|hole| {
                    [
                        (vec![hole], vec![], HoleKind::Black),
                        (
                            vec![hole],
                            vec![],
                            HoleKind::Gray {
                                period: 3,
                                active_phase: 1,
                                pattern: None,
                            },
                        ),
                    ]
                })
                .collect();
            for (i, &edge) in graph.edges.iter().enumerate() {
                hazards.push((vec![], vec![edge], HoleKind::Black));
                for &next in graph.edges.iter().skip(i + 1).take(2) {
                    hazards.push((vec![], vec![edge, next], HoleKind::Black));
                }
            }
            for (holes, black_links, kind) in hazards {
                for comm in [CommModel::Whiteboard, CommModel::F2f, CommModel::Tokens] {
                    for timing in [Timing::Sync, Timing::Async] {
                        for dynamics in [
                            Dynamics::Static,
                            Dynamics::OneInterval,
                            Dynamics::Periodic { period: 2 },
                            Dynamics::OneIntervalSeeded { seed: 19 },
                        ] {
                            for placement in [Placement::default(), Placement::Dispersed] {
                                let mut cfg = base_cfg(topology.clone(), holes.clone(), 4);
                                cfg.black_links = black_links.clone();
                                cfg.hole_kind = kind.clone();
                                cfg.timing = timing;
                                cfg.placement = placement;
                                cfg.dynamics = dynamics;
                                cfg.comm = comm;
                                match GraphBhsSim::new(cfg) {
                                    Ok(mut sim) => {
                                        assert_no_false_report(&mut sim, 96);
                                        checked += 1;
                                    }
                                    Err(error) => assert!(
                                        error.contains("remain connected")
                                            || error.contains("require synchronous timing"),
                                        "{error}"
                                    ),
                                }
                            }
                        }
                    }
                }
            }
        }
        assert!(checked > 5_000);
        eprintln!("checked {checked} valid configurations");
    }

    #[test]
    fn s32_to_s36_validation_rejects_invalid_configs() {
        // Hole at rooted homebase
        let err = GraphBhsSim::new(base_cfg(TopologySpec::Ring { nodes: 6 }, vec![0], 2));
        assert!(err.is_err());
        // Invalid black link (not an edge in ring)
        let mut bad_bl = base_cfg(TopologySpec::Ring { nodes: 6 }, vec![], 2);
        bad_bl.black_links = vec![(0, 3)];
        assert!(GraphBhsSim::new(bad_bl).is_err());
        // Self-loop in arbitrary graph
        let bad_arb = base_cfg(
            TopologySpec::Arbitrary {
                nodes: 4,
                edges: vec![(0, 1), (1, 1), (1, 2), (2, 3)],
            },
            vec![3],
            2,
        );
        assert!(GraphBhsSim::new(bad_arb).is_err());
        // Periodic period < 2
        let mut bad_dyn = base_cfg(TopologySpec::Ring { nodes: 6 }, vec![3], 2);
        bad_dyn.dynamics = Dynamics::Periodic { period: 1 };
        assert!(GraphBhsSim::new(bad_dyn).is_err());
        // Overlapping fault roles
        let mut bad_fault = base_cfg(TopologySpec::Ring { nodes: 6 }, vec![3], 3);
        bad_fault.weak_byzantine = vec![1];
        bad_fault.strong_byzantine = vec![1];
        assert!(GraphBhsSim::new(bad_fault).is_err());
    }

    #[test]
    fn model_validation_rejects_unsupported_hazards_and_faults() {
        let baseline = base_cfg(TopologySpec::Complete { nodes: 6 }, vec![3], 4);
        let mut cfg = baseline.clone();
        cfg.black_links = vec![(1, 2)];
        assert!(GraphBhsSim::new(cfg).unwrap_err().contains("combined"));
        let mut cfg = baseline.clone();
        cfg.holes.clear();
        cfg.black_links = vec![(0, 1), (0, 2), (0, 3), (0, 4), (1, 2)];
        assert!(GraphBhsSim::new(cfg).unwrap_err().contains("at most 4"));
        let mut cfg = base_cfg(TopologySpec::Ring { nodes: 6 }, vec![], 4);
        cfg.black_links = vec![(0, 1), (3, 4)];
        assert!(GraphBhsSim::new(cfg)
            .unwrap_err()
            .contains("remain connected"));
        let mut cfg = baseline.clone();
        cfg.placement = Placement::Dispersed;
        cfg.agents = 6;
        assert!(GraphBhsSim::new(cfg)
            .unwrap_err()
            .contains("one non-hole vertex per agent"));
        let mut cfg = baseline.clone();
        cfg.weak_byzantine = vec![1];
        cfg.strong_byzantine = vec![2];
        cfg.fault_bound = Some(1);
        assert!(GraphBhsSim::new(cfg).unwrap_err().contains("fault_bound"));
        let mut cfg = baseline;
        cfg.hole_kind = HoleKind::Gray {
            period: 3,
            active_phase: 1,
            pattern: None,
        };
        assert!(GraphBhsSim::new(cfg.clone())
            .unwrap_err()
            .contains("synchronous timing"));
        cfg.timing = Timing::Sync;
        cfg.crash = vec![CrashSpec {
            agent: 1,
            at_step: 2,
        }];
        assert!(GraphBhsSim::new(cfg).unwrap_err().contains("crash faults"));
    }

    #[test]
    fn seeded_one_interval_spans_and_removes_multiple_edges() {
        let graph = Graph::from_topology(&TopologySpec::Complete { nodes: 8 }).unwrap();
        for seed in [0, 11, u64::MAX] {
            let dynamics = Dynamics::OneIntervalSeeded { seed };
            let tree: Vec<_> = graph
                .edges
                .iter()
                .enumerate()
                .filter_map(|(id, &edge)| graph.edge_available(id, 0, dynamics).then_some(edge))
                .collect();
            assert_eq!(tree.len(), graph.nodes - 1);
            assert!(Graph::build(graph.nodes, tree, false).is_ok());
            assert!((0..graph.edges.len()).all(|id| graph.edge_available(id, 1, dynamics)));
        }
        assert_ne!(
            graph.seeded_spanning_tree(0),
            graph.seeded_spanning_tree(11)
        );
        let mixed = Graph::from_topology(&TopologySpec::Arbitrary {
            nodes: 5,
            edges: vec![(0, 1), (1, 2), (2, 0), (2, 3), (3, 4)],
        })
        .unwrap();
        assert_eq!(mixed.non_bridge_edges, vec![0, 1, 2]);
        for edge in 0..mixed.edges.len() {
            assert_eq!(
                mixed.non_bridge_edges.contains(&edge),
                mixed.is_connected_without(Some(edge))
            );
        }
    }

    #[test]
    fn caps_events_and_stops_at_the_hard_step_limit() {
        let mut sim =
            GraphBhsSim::new(base_cfg(TopologySpec::Ring { nodes: 7 }, vec![3], 4)).unwrap();
        sim.events = vec![
            GraphEvent::TemporalDelay {
                step: 0,
                agent: 0,
                node: 0,
                port: 0
            };
            MAX_GRAPH_EVENTS
        ];
        sim.record(GraphEvent::TemporalDelay {
            step: 1,
            agent: 0,
            node: 0,
            port: 0,
        });
        assert_eq!(sim.events.len(), MAX_GRAPH_EVENTS);
        assert_eq!(sim.last_events.len(), 1);
        assert_eq!(sim.summary().dropped_events, 1);
        sim.step = MAX_GRAPH_STEPS - 1;
        assert_eq!(sim.step_once(), GraphOutcome::Incomplete);
        assert_eq!(sim.step, MAX_GRAPH_STEPS);
        assert_eq!(sim.step_once(), GraphOutcome::Incomplete);
        assert_eq!(sim.step, MAX_GRAPH_STEPS);
    }

    #[test]
    fn s32_run_file_serializes_clean_json() {
        let mut sim =
            GraphBhsSim::new(base_cfg(TopologySpec::Ring { nodes: 6 }, vec![3], 2)).unwrap();
        assert_eq!(sim.run(2_000), GraphOutcome::Solved);
        let rf = sim.run_file();
        let json = serde_json::to_string(&rf).unwrap();
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(v["format"], GRAPH_RUN_FORMAT);
        assert_eq!(v["summary"]["outcome"], "solved");
        assert_eq!(v["summary"]["node_ids"], "labelled");
        assert_eq!(
            v["summary"]["knowledge"],
            serde_json::json!({
                "n": 6, "m": 6, "k": 2, "expected_holes": 1, "expected_black_links": 0,
                "fault_bound": 0,
            })
        );
        assert_eq!(v["summary"]["discovered_holes"], serde_json::json!([3]));
        assert!(!v["events"].as_array().unwrap().is_empty());
    }
}
