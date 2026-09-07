//! Timed scouts, for known n and message-only faults. See PROOF.md.
//! Control reads only home `return_ok` receipts, never warnings or fault flags.
use super::*;

impl Simulation {
    pub(crate) fn timed_search_bound(&self, hole: usize) -> usize {
        hole * ((self.config.fault_bound + 1) * (hole + 2) + 1)
    }
    pub(crate) fn timed_receipts(&self) -> Vec<usize> {
        self.board
            .iter()
            .filter(|m| {
                m.node == 0
                    && m.kind == "return_ok"
                    && m.operation == "timed"
                    && m.attempt == self.depth
                    && m.agent <= self.config.fault_bound
            })
            .map(|m| m.agent)
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect()
    }
    pub(crate) fn timed_writers(&self) -> Vec<Intent> {
        if self.operation != Operation::TimedProbe || !self.agents[self.scout].alive {
            return vec![];
        }
        let receipt = self.mission_tick == 2 * self.depth;
        let port = if receipt {
            None
        } else {
            Some(usize::from(self.mission_tick >= self.depth))
        };
        let mut r = self.intent(
            self.scout,
            if receipt { "return_ok" } else { "departure" },
            port,
            "timed",
            vec![],
        );
        r.attempt = self.depth;
        if receipt {
            r.text = format!(
                "RETURN_OK({}): A{} completed the trip to v{} and returned to home.",
                self.depth,
                self.scout + 1,
                self.depth
            );
        }
        vec![r]
    }
    pub(crate) fn timed_next_moves(&self) -> Vec<Motion> {
        let instructions: Vec<_> = if self.operation == Operation::Patrol {
            self.agents
                .iter()
                .filter(|a| a.alive)
                .map(|a| {
                    let port = if Some(self.neighbor(a.node, a.patrol_port)) == a.known_hole {
                        1 - a.patrol_port
                    } else {
                        a.patrol_port
                    };
                    (a.id, port)
                })
                .collect()
        } else if self.operation == Operation::TimedProbe
            && self.mission_tick < 2 * self.depth
            && self.agents[self.scout].alive
        {
            vec![(self.scout, usize::from(self.mission_tick >= self.depth))]
        } else {
            vec![]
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
    pub(crate) fn step_timed(&mut self, decisions: Vec<Decision>) -> Result<(), String> {
        let old_operation = self.operation;
        let records = self.timed_writers();
        let has_records = !records.is_empty();
        let motions = self.timed_next_moves();
        // Read before writing/movement. The assessment has its own round after
        // every scout's 2d-move + 1-receipt-round slot, even if a scout is absent.
        let receipts = self.timed_receipts();
        self.round += 1;
        self.write(records, &decisions);
        if has_records {
            self.event += 1;
        }
        match old_operation {
            Operation::TimedProbe => {
                if self.mission_tick == 0 {
                    self.note("probe", format!("A{} has a {}-round slot to probe v{} and report at home. All other agents wait; the slot deadline never shortens after a loss.", self.scout+1, 2*self.depth+1, self.depth));
                }
                if self.mission_tick == 2 * self.depth {
                    self.scout += 1;
                    self.mission_tick = 0;
                    if self.scout == self.config.fault_bound + 1 {
                        self.operation = Operation::TimedAssess;
                    }
                } else {
                    self.mission_tick += 1;
                }
            }
            Operation::TimedAssess => {
                if !receipts.is_empty() {
                    self.note("proof", format!("Home reads completed-trip receipt(s) from {}. v{} is safe. Only now does the next depth begin.", receipts.iter().map(|id|format!("A{}",id+1)).collect::<Vec<_>>().join(", "), self.depth));
                    self.depth += 1;
                    if self.depth >= self.config.nodes {
                        return Err(
                            "No hole found within the known ring size: model invariant failed."
                                .into(),
                        );
                    }
                    self.scout = 0;
                    self.operation = Operation::TimedProbe;
                } else {
                    // Local home board + shared clock + f bound. No test of
                    // physical scout presence, global deaths, or hole location.
                    let hole = self.depth;
                    self.inferred_hole = Some(hole);
                    self.edges[hole - 1] = EdgeState::Dangerous;
                    self.edges[hole] = EdgeState::Dangerous;
                    for a in self.agents.iter_mut().skip(self.config.fault_bound + 1) {
                        a.known_hole = Some(hole);
                    }
                    self.operation = Operation::Patrol;
                    self.note("proof", format!("No RETURN_OK({hole}) after all {} scout deadlines. At least one scout was honest, so a safe trip could not be silent. All guards infer BH v{hole} locally at home and begin patrol.", self.config.fault_bound+1));
                }
            }
            Operation::Patrol => (),
            _ => unreachable!(),
        }
        for motion in motions {
            let id = motion.agent;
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
            // The world's destruction rule is the only use of the true hole.
            if motion.to == self.config.black_hole {
                self.agents[id].alive = false;
                self.note("loss",format!("A{} is destroyed. Guards still wait for every scheduled deadline; they receive no remote notification.",id+1));
            } else {
                self.visited[motion.to] = true;
                self.agents[id].seen[motion.to] = true;
                let edge = self.edge(motion.from, motion.port);
                self.edges[edge] = EdgeState::Safe;
                if old_operation == Operation::Patrol {
                    self.agents[id].patrol_moves += 1;
                    self.agents[id].patrol_port = motion.port;
                }
            }
        }
        if old_operation == Operation::Patrol {
            self.patrol_cycles = self
                .agents
                .iter()
                .filter(|a| a.alive)
                .map(|a| a.patrol_moves / (2 * (self.config.nodes - 2)))
                .min()
                .unwrap_or(0);
            if self.patrol_cycles > 0 && !self.demo_complete {
                self.demo_complete = true;
                self.note("complete","Every guard completed a full safe-path patrol period. At least one is honest. Repeating the same reflections gives perpetual exploration.");
            }
        }
        Ok(())
    }
}

// Exact message-state quotient for a FIXED fault placement. Since timed control
// reads only return_ok records, every other board record and observer-only trace
// is erased. Erasing does not change pending writes, decisions, or future reads.
fn reduce(s: &mut Simulation) {
    s.board.retain(|m| m.kind == "return_ok");
    s.log.clear();
    s.decisions.clear();
}
fn same_control(a: &Simulation, b: &Simulation) -> bool {
    a.round == b.round
        && a.event == b.event
        && a.operation == b.operation
        && a.depth == b.depth
        && a.scout == b.scout
        && a.mission_tick == b.mission_tick
        && a.agents == b.agents
        && a.edges == b.edges
        && a.visited == b.visited
        && a.inferred_hole == b.inferred_hole
        && a.moves == b.moves
        && a.patrol_cycles == b.patrol_cycles
        && a.demo_complete == b.demo_complete
        && serde_json::to_string(&a.board).unwrap() == serde_json::to_string(&b.board).unwrap()
}

#[derive(Serialize)]
pub struct Verification {
    pub nodes: usize,
    pub fault_bound: usize,
    pub black_hole: usize,
    pub faulty_scouts: usize,
    pub config: Config,
    pub passed: bool,
    pub rounds: usize,
    pub branches: usize,
    pub decision_points: usize,
    pub binary_choices: usize,
    pub ternary_choices: usize,
    pub honest_survivors: usize,
    pub losses: usize,
    pub error: Option<String>,
}

// Placement symmetry: scout identities affect which receipt slots are filled,
// but guards inspect only existence after ALL slots. Check every possible
// number b=0..f of faulty scouts. Guard faults never affect a write or a move;
// use f-b faulty guards for the minimum honest-survivor bound in each class.
pub fn verify(
    nodes: usize,
    fault_bound: usize,
    black_hole: usize,
    faulty_scouts: usize,
) -> Result<Verification, String> {
    if !(3..=40).contains(&nodes) || !(1..=12).contains(&fault_bound) {
        return Err("Verification supports n=3–40 and f=1–12.".into());
    }
    if faulty_scouts > fault_bound {
        return Err("Faulty scout count exceeds f.".into());
    }
    let config = Config {
        nodes,
        black_hole,
        fault_bound,
        agents: 2 * fault_bound + 2,
        byzantine: (0..faulty_scouts)
            .chain(fault_bound + 1..2 * fault_bound + 1 - faulty_scouts)
            .collect(),
        algorithm: Algorithm::TimedScouts,
        launch_gap: 1,
    };
    let mut s = Simulation::new(config.clone())?;
    let mut result = Verification {
        nodes,
        fault_bound,
        black_hole,
        faulty_scouts,
        config,
        passed: false,
        rounds: 0,
        branches: 0,
        decision_points: 0,
        binary_choices: 0,
        ternary_choices: 0,
        honest_survivors: 0,
        losses: 0,
        error: None,
    };
    let limit = s.timed_search_bound(black_hole) + 4 * (nodes - 2);
    let mut first_period = None;
    while s.round < limit {
        reduce(&mut s);
        let pending = s.pending();
        if pending.len() > 1 {
            return Err("Message quotient requires at most one writer per round.".into());
        }
        let actions: Vec<Option<Decision>> = if let Some(p) = pending.first() {
            result.decision_points += 1;
            if p.allowed.len() == 2 {
                result.binary_choices += 1;
            } else {
                result.ternary_choices += 1;
            }
            p.allowed
                .iter()
                .map(|&action| {
                    Some(Decision {
                        agent: p.agent,
                        action,
                    })
                })
                .collect()
        } else {
            vec![None]
        };
        let mut canonical = None;
        for action in actions {
            let mut branch = s.clone();
            branch.step(action.into_iter().collect())?;
            result.branches += 1;
            reduce(&mut branch);
            if canonical
                .as_ref()
                .is_some_and(|previous| !same_control(previous, &branch))
            {
                result.error = Some(format!(
                    "Adversarial choices change protocol state at round {}.",
                    branch.round
                ));
                return Ok(result);
            }
            canonical = Some(branch);
        }
        s = canonical.unwrap();
        if s.inferred_hole.is_some_and(|h| h != black_hole) {
            result.error = Some("False identification.".into());
            return Ok(result);
        }
        if s.round == s.timed_search_bound(black_hole) + 2 * (nodes - 2) {
            first_period = Some(s.next_moves());
        }
    }
    result.rounds = s.round;
    result.honest_survivors = s.agents.iter().filter(|a| a.alive && !a.byzantine).count();
    result.losses = s.agents.iter().filter(|a| !a.alive).count();
    result.passed = s.inferred_hole == Some(black_hole)
        && result.honest_survivors > 0
        && result.losses == fault_bound + 1
        && s.patrol_cycles == 2
        && first_period == Some(s.next_moves())
        && s.agents.iter().filter(|a| a.alive).all(|a| {
            a.known_hole == Some(black_hole) && (0..nodes).all(|v| v == black_hole || a.seen[v])
        });
    if !result.passed {
        result.error =
            Some("Identification, survival, coverage, or patrol recurrence failed.".into());
    }
    Ok(result)
}

#[wasm_bindgen]
pub fn verify_timed_case(
    nodes: usize,
    fault_bound: usize,
    black_hole: usize,
    faulty_scouts: usize,
) -> Result<String, JsValue> {
    verify(nodes, fault_bound, black_hole, faulty_scouts)
        .map(|r| serde_json::to_string(&r).unwrap())
        .map_err(|e| JsValue::from_str(&e))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_quotient_checks_every_message_branch_in_small_rings() {
        for f in 1..=4 {
            for n in 3..=8 {
                for h in 1..n {
                    for b in 0..=f {
                        let r = verify(n, f, h, b).unwrap();
                        assert!(r.passed, "f={f} n={n} h={h} b={b}: {:?}", r.error);
                    }
                }
            }
        }
    }
    #[test]
    fn every_concrete_fault_placement_matches_the_symmetry_reduction() {
        for f in 1..=3 {
            let count = 2 * f + 2;
            for mask in 0_u32..1 << count {
                if mask.count_ones() as usize > f {
                    continue;
                }
                for h in 1..5 {
                    let mut c = verify(5, f, h, 0).unwrap().config;
                    c.byzantine = (0..count).filter(|id| mask & (1 << id) != 0).collect();
                    let mut s = Simulation::new(c).unwrap();
                    while !s.demo_complete {
                        let ds = s
                            .pending()
                            .iter()
                            .map(|p| Decision {
                                agent: p.agent,
                                action: p.allowed[(s.round + p.agent) % p.allowed.len()],
                            })
                            .collect();
                        s.step(ds).unwrap();
                        reduce(&mut s);
                    }
                    assert_eq!(s.inferred_hole, Some(h));
                    assert!(s.agents.iter().any(|a| a.alive && !a.byzantine));
                    assert_eq!(s.round, s.timed_search_bound(h) + 2 * (5 - 2));
                }
            }
        }
    }
    #[test]
    fn supported_maximum_has_bounded_termination() {
        let r = verify(40, 12, 39, 12).unwrap();
        assert!(r.passed, "{:?}", r.error);
    }
}
