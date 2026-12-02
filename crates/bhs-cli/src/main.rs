//! Native CLI for BlackHoleSearch.
//!
//! Subcommands:
//!   ring-bhs divide run    --nodes N --hole H [--policy round-robin|random|favor0|favor1]
//!                          [--seed S] [--schedule 0,1,...] [--max-steps K] [--out FILE]
//!   ring-bhs divide verify --nodes N [--hole H] [--out FILE]
//!   ring-bhs divide replay FILE
//!   ring-bhs graph  run    --topology ring|tree|grid|complete|hypercube|arbitrary
//!                          [--nodes N] [--rows R --cols C] [--dim D] [--branching B]
//!                          [--edges u-v,...] [--agents K]
//!                          [--timing sync|async] [--policy round-robin|random|adversarial]
//!                          [--seed S] [--placement rooted|rooted:H|dispersed|explicit:v1,...]
//!                          [--comm whiteboard|f2f|local|tokens] [--tokens-per-agent T]
//!                          [--hole H | --holes h1,h2,...] [--hole-kind black|gray]
//!                          [--gray-period P] [--gray-active-phase A] [--gray-pattern 1,0,...]
//!                          [--black-links u-v,...] [--crash a@step,...]
//!                          [--weak-byzantine a1,...] [--strong-byzantine a1,...]
//!                          [--fault-bound F] [--dynamics static|1-interval|1-interval-seeded:S|periodic:K]
//!                          [--max-steps K] [--out FILE]

use bhs_core::divide::{verify, DivideConfig, DivideSim, Outcome, Policy};
use bhs_core::graph_bhs::{
    CommModel, CrashSpec, Dynamics, GraphBhsConfig, GraphBhsSim, GraphOutcome, HoleKind, Placement,
    SchedulePolicy, Timing, TopologySpec,
};
use std::collections::HashMap;
use std::process::ExitCode;

const USAGE: &str = "usage:
  ring-bhs divide run    --nodes N --hole H [--policy round-robin|random|favor0|favor1]
                         [--seed S] [--schedule 0,1,...] [--max-steps K] [--out FILE]
  ring-bhs divide verify --nodes N [--hole H] [--out FILE]
  ring-bhs divide replay FILE
  ring-bhs graph  run    --topology ring|tree|grid|complete|hypercube|arbitrary
                         [--nodes N] [--rows R --cols C] [--dim D] [--branching B]
                         [--edges u-v,...] [--agents K]
                         [--timing sync|async] [--policy round-robin|random|adversarial]
                         [--seed S] [--placement rooted|rooted:H|dispersed|explicit:v1,...]
                         [--comm whiteboard|f2f|local|tokens] [--tokens-per-agent T]
                         [--hole H | --holes h1,h2,...] [--hole-kind black|gray]
                         [--gray-period P] [--gray-active-phase A] [--gray-pattern 1,0,...]
                         [--black-links u-v,...] [--crash a@step,...]
                         [--weak-byzantine a1,...] [--strong-byzantine a1,...]
                         [--fault-bound F] [--dynamics static|1-interval|1-interval-seeded:S|periodic:K]
                         [--max-steps K] [--out FILE]

Exit codes: 0 solved/passed, 1 failed, 2 incomplete or usage error.";

fn flags(args: &[String]) -> Result<(HashMap<String, String>, Vec<String>), String> {
    let (mut map, mut rest) = (HashMap::new(), vec![]);
    let mut it = args.iter();
    while let Some(a) = it.next() {
        if let Some(k) = a.strip_prefix("--") {
            let v = it.next().ok_or(format!("--{k} needs a value"))?;
            map.insert(k.to_string(), v.clone());
        } else {
            rest.push(a.clone());
        }
    }
    Ok((map, rest))
}
fn num(map: &HashMap<String, String>, k: &str) -> Result<Option<usize>, String> {
    map.get(k)
        .map(|v| v.parse().map_err(|_| format!("--{k} must be a number")))
        .transpose()
}
fn write(path: Option<&String>, text: &str) -> Result<(), String> {
    match path {
        Some(p) => std::fs::write(p, text).map_err(|e| format!("{p}: {e}")),
        None => Ok(()),
    }
}
fn summary(sim: &DivideSim, note: Option<&str>) -> String {
    let a = &sim.core;
    serde_json::json!({
        "algorithm": "divide",
        "nodes": sim.config.nodes,
        "black_hole": sim.config.black_hole,
        "outcome": sim.outcome(),
        "complete": sim.finished(),
        "note": note,
        "steps": sim.trace.len(),
        "moves": sim.moves,
        "total_moves": sim.moves[0] + sim.moves[1],
        "alive": a.alive,
        "known_hole": [a.agents[0].known_hole, a.agents[1].known_hole],
        "rounds": a.agents.iter().map(|m| m.stage).max(),
    })
    .to_string()
}
fn code(sim: &DivideSim) -> ExitCode {
    match sim.outcome() {
        Outcome::Solved => ExitCode::SUCCESS,
        Outcome::Failed => ExitCode::from(1),
        Outcome::Running => ExitCode::from(2),
    }
}

fn run(args: &[String]) -> Result<ExitCode, String> {
    let (f, rest) = flags(args)?;
    if !rest.is_empty() {
        return Err(format!("unexpected argument {}", rest[0]));
    }
    let nodes = num(&f, "nodes")?.ok_or("--nodes is required")?;
    let black_hole = num(&f, "hole")?.ok_or("--hole is required")?;
    let max = num(&f, "max-steps")?.unwrap_or(1_000_000);
    let policy = if let Some(s) = f.get("schedule") {
        let list = s
            .split(',')
            .filter(|x| !x.trim().is_empty())
            .map(|x| {
                x.trim()
                    .parse::<usize>()
                    .map_err(|_| format!("bad agent '{x}' in --schedule"))
            })
            .collect::<Result<Vec<_>, _>>()?;
        Policy::Script(list)
    } else {
        match f.get("policy").map(String::as_str).unwrap_or("round-robin") {
            "round-robin" => Policy::RoundRobin,
            "random" => Policy::Random(num(&f, "seed")?.unwrap_or(1) as u64),
            "favor0" => Policy::Favor(0),
            "favor1" => Policy::Favor(1),
            p => return Err(format!("unknown policy {p}")),
        }
    };
    let mut sim = DivideSim::new(DivideConfig { nodes, black_hole })?;
    let note = sim.run(&policy, max).err();
    write(
        f.get("out"),
        &serde_json::to_string_pretty(&sim.run_file()).unwrap(),
    )?;
    println!("{}", summary(&sim, note.as_deref()));
    Ok(code(&sim))
}

fn verify_cmd(args: &[String]) -> Result<ExitCode, String> {
    let (f, _) = flags(args)?;
    let n = num(&f, "nodes")?.ok_or("--nodes is required")?;
    let holes: Vec<usize> = match num(&f, "hole")? {
        Some(h) => vec![h],
        None => (1..n).collect(),
    };
    let mut results = vec![];
    for h in holes {
        let r = verify(n, h)?;
        eprintln!(
            "n={n} hole=v{h}: {} · {} states, {} terminal · moves {}..{} · max steps {} · rounds ≤ {}",
            if r.passed { "PASSED" } else { "FAILED" },
            r.states, r.terminal_states, r.min_moves, r.max_moves, r.max_steps, r.max_stage
        );
        results.push(r);
    }
    let passed = results.iter().all(|r| r.passed);
    let text = serde_json::to_string_pretty(&serde_json::json!({
        "algorithm": "divide", "check": "every interleaving of atomic actions",
        "nodes": n, "passed": passed, "results": results,
    }))
    .unwrap();
    write(f.get("out"), &text)?;
    println!(
        "{}",
        serde_json::json!({"nodes": n, "passed": passed, "cases": results.len(),
        "max_moves": results.iter().map(|r| r.max_moves).max()})
    );
    Ok(if passed {
        ExitCode::SUCCESS
    } else {
        ExitCode::from(1)
    })
}

fn replay(args: &[String]) -> Result<ExitCode, String> {
    let path = args.first().ok_or("replay needs a FILE")?;
    let text = std::fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))?;
    let sim = DivideSim::replay(&text)?;
    println!("{}", summary(&sim, Some("replayed and validated")));
    Ok(code(&sim))
}

// ---------------------------------------------------------------------------
// General-graph BHS subcommand (`ring-bhs graph run ...`)
// ---------------------------------------------------------------------------

fn parse_usize_list(raw: &str, flag: &str) -> Result<Vec<usize>, String> {
    raw.split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            s.parse::<usize>()
                .map_err(|_| format!("invalid number '{s}' in --{flag}"))
        })
        .collect()
}

fn parse_edge_list(raw: &str, flag: &str) -> Result<Vec<(usize, usize)>, String> {
    let mut out = Vec::new();
    for tok in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        let parts: Vec<&str> = if tok.contains('-') {
            tok.split('-').collect()
        } else if tok.contains(':') {
            tok.split(':').collect()
        } else {
            return Err(format!("edge '{tok}' in --{flag} must use u-v or u:v"));
        };
        if parts.len() != 2 {
            return Err(format!("edge '{tok}' in --{flag} must have two endpoints"));
        }
        let u = parts[0]
            .trim()
            .parse::<usize>()
            .map_err(|_| format!("invalid vertex '{}' in --{flag}", parts[0]))?;
        let v = parts[1]
            .trim()
            .parse::<usize>()
            .map_err(|_| format!("invalid vertex '{}' in --{flag}", parts[1]))?;
        out.push((u, v));
    }
    Ok(out)
}

fn parse_crash_list(raw: &str) -> Result<Vec<CrashSpec>, String> {
    let mut out = Vec::new();
    for tok in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        if let Some((a_s, step_s)) = tok.split_once('@') {
            let agent = a_s
                .trim()
                .parse::<usize>()
                .map_err(|_| format!("invalid agent '{a_s}' in --crash"))?;
            let at_step = step_s
                .trim()
                .parse::<usize>()
                .map_err(|_| format!("invalid step '{step_s}' in --crash"))?;
            out.push(CrashSpec { agent, at_step });
        } else {
            let agent = tok
                .parse::<usize>()
                .map_err(|_| format!("invalid agent '{tok}' in --crash"))?;
            out.push(CrashSpec { agent, at_step: 3 });
        }
    }
    Ok(out)
}

fn factor_grid(n: usize) -> Result<(usize, usize), String> {
    if n < 2 {
        return Err("grid requires at least 2 nodes".into());
    }
    let mut r = (n as f64).sqrt() as usize;
    while r > 1 && !n.is_multiple_of(r) {
        r -= 1;
    }
    Ok((r, n / r))
}

fn parse_topology(f: &HashMap<String, String>) -> Result<TopologySpec, String> {
    let raw = f
        .get("topology")
        .map(String::as_str)
        .unwrap_or("ring")
        .trim();
    let (kind, param) = match raw.split_once(':') {
        Some((k, p)) => (k, Some(p)),
        None => (raw, None),
    };
    match kind {
        "ring" => {
            let nodes = num(f, "nodes")?.unwrap_or(8);
            Ok(TopologySpec::Ring { nodes })
        }
        "tree" => {
            let nodes = num(f, "nodes")?.unwrap_or(7);
            let branching = match param {
                Some(p) => p
                    .parse::<usize>()
                    .map_err(|_| format!("invalid tree branching '{p}'"))?,
                None => num(f, "branching")?.unwrap_or(2),
            };
            Ok(TopologySpec::Tree { nodes, branching })
        }
        "grid" => {
            if let Some(p) = param {
                let (rs, cs) = p
                    .split_once('x')
                    .ok_or_else(|| format!("grid shorthand '{p}' must be RxC (e.g. grid:3x3)"))?;
                let rows = rs
                    .parse::<usize>()
                    .map_err(|_| format!("invalid grid rows '{rs}'"))?;
                let cols = cs
                    .parse::<usize>()
                    .map_err(|_| format!("invalid grid cols '{cs}'"))?;
                Ok(TopologySpec::Grid { rows, cols })
            } else if let (Some(rows), Some(cols)) = (num(f, "rows")?, num(f, "cols")?) {
                Ok(TopologySpec::Grid { rows, cols })
            } else if let Some(n) = num(f, "nodes")? {
                let (rows, cols) = factor_grid(n)?;
                Ok(TopologySpec::Grid { rows, cols })
            } else {
                Ok(TopologySpec::Grid { rows: 3, cols: 3 })
            }
        }
        "complete" => {
            let nodes = num(f, "nodes")?.unwrap_or(5);
            Ok(TopologySpec::Complete { nodes })
        }
        "hypercube" => {
            let dim = if let Some(p) = param {
                p.parse::<usize>()
                    .map_err(|_| format!("invalid hypercube dim '{p}'"))?
            } else if let Some(d) = num(f, "dim")? {
                d
            } else if let Some(n) = num(f, "nodes")? {
                if n < 2 || !n.is_power_of_two() {
                    return Err(format!("hypercube --nodes must be a power of 2 >= 2, got {n}"));
                }
                n.trailing_zeros() as usize
            } else {
                3
            };
            Ok(TopologySpec::Hypercube { dim })
        }
        "arbitrary" => {
            let edge_str = f
                .get("edges")
                .map(String::as_str)
                .or(param)
                .ok_or("--edges u-v,... is required for --topology arbitrary")?;
            let edges = parse_edge_list(edge_str, "edges")?;
            let max_v = edges
                .iter()
                .flat_map(|&(u, v)| [u, v])
                .max()
                .ok_or("arbitrary topology requires at least one edge")?;
            let nodes = num(f, "nodes")?.unwrap_or(max_v + 1);
            Ok(TopologySpec::Arbitrary { nodes, edges })
        }
        other => Err(format!(
            "unknown topology '{other}' (expected ring|tree|grid|complete|hypercube|arbitrary)"
        )),
    }
}

fn parse_placement(raw: &str) -> Result<Placement, String> {
    let s = raw.trim();
    if s == "rooted" {
        return Ok(Placement::Rooted { home: 0 });
    }
    if let Some(h_s) = s.strip_prefix("rooted:") {
        let home = h_s
            .trim()
            .parse::<usize>()
            .map_err(|_| format!("invalid rooted home '{h_s}'"))?;
        return Ok(Placement::Rooted { home });
    }
    if s == "dispersed" || s == "scattered" {
        return Ok(Placement::Dispersed);
    }
    if let Some(list_s) = s.strip_prefix("explicit:") {
        let positions = parse_usize_list(list_s, "placement")?;
        if positions.is_empty() {
            return Err("explicit placement requires at least one vertex".into());
        }
        return Ok(Placement::Explicit { positions });
    }
    Err(format!(
        "unknown placement '{raw}' (expected rooted|rooted:H|dispersed|explicit:v1,v2,...)"
    ))
}

fn parse_dynamics(raw: &str) -> Result<Dynamics, String> {
    let s = raw.trim();
    if s == "static" {
        return Ok(Dynamics::Static);
    }
    if s == "1-interval" || s == "one-interval" {
        return Ok(Dynamics::OneInterval);
    }
    if let Some(raw_seed) = s.strip_prefix("1-interval-seeded:") {
        let seed = raw_seed
            .parse::<u64>()
            .map_err(|_| format!("invalid seed '{raw_seed}' in --dynamics"))?;
        return Ok(Dynamics::OneIntervalSeeded { seed });
    }
    if let Some(k_s) = s.strip_prefix("periodic:") {
        let period = k_s
            .trim()
            .parse::<usize>()
            .map_err(|_| format!("invalid period '{k_s}' in --dynamics"))?;
        return Ok(Dynamics::Periodic { period });
    }
    Err(format!(
        "unknown dynamics '{raw}' (expected static|1-interval|1-interval-seeded:S|periodic:K)"
    ))
}

fn graph_run(args: &[String]) -> Result<ExitCode, String> {
    let (f, rest) = flags(args)?;
    if !rest.is_empty() {
        return Err(format!("unexpected argument {}", rest[0]));
    }

    let topology = parse_topology(&f)?;
    let n = topology.node_count();

    let timing = match f.get("timing").map(String::as_str).unwrap_or("async") {
        "sync" => Timing::Sync,
        "async" => Timing::Async,
        t => return Err(format!("unknown timing '{t}' (expected sync|async)")),
    };

    let policy = match f.get("policy").map(String::as_str).unwrap_or("round-robin") {
        "round-robin" => SchedulePolicy::RoundRobin,
        "random" => SchedulePolicy::Random {
            seed: num(&f, "seed")?.unwrap_or(1) as u64,
        },
        "adversarial" => SchedulePolicy::Adversarial,
        p => {
            return Err(format!(
                "unknown policy '{p}' (expected round-robin|random|adversarial)"
            ))
        }
    };

    let placement = match f.get("placement") {
        Some(raw) => parse_placement(raw)?,
        None => Placement::Rooted { home: 0 },
    };

    let comm = match f.get("comm").map(String::as_str).unwrap_or("whiteboard") {
        "whiteboard" => CommModel::Whiteboard,
        "f2f" | "local" => CommModel::F2f,
        "tokens" => CommModel::Tokens,
        c => {
            return Err(format!(
                "unknown comm '{c}' (expected whiteboard|f2f|local|tokens)"
            ))
        }
    };
    let tokens_per_agent = num(&f, "tokens-per-agent")?.unwrap_or(2);

    let black_links = match f.get("black-links") {
        Some(raw) => parse_edge_list(raw, "black-links")?,
        None => Vec::new(),
    };

    let holes = if let Some(raw) = f.get("holes") {
        parse_usize_list(raw, "holes")?
    } else if let Some(h) = num(&f, "hole")? {
        vec![h]
    } else if black_links.is_empty() {
        let default_hole = match topology {
            TopologySpec::Ring { .. } => n / 2,
            _ => n.saturating_sub(1),
        };
        vec![default_hole]
    } else {
        Vec::new()
    };

    let hole_kind = match f.get("hole-kind").map(String::as_str).unwrap_or("black") {
        "black" => HoleKind::Black,
        "gray" => {
            let period = num(&f, "gray-period")?.unwrap_or(2);
            let active_phase = num(&f, "gray-active-phase")?.unwrap_or(1);
            let pattern = match f.get("gray-pattern") {
                Some(raw) => {
                    let mut pat = Vec::new();
                    for tok in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
                        match tok {
                            "1" | "true" | "active" => pat.push(true),
                            "0" | "false" | "dormant" => pat.push(false),
                            _ => {
                                return Err(format!(
                                    "invalid entry '{tok}' in --gray-pattern (use 1/0 or true/false)"
                                ))
                            }
                        }
                    }
                    Some(pat)
                }
                None => None,
            };
            HoleKind::Gray {
                period,
                active_phase,
                pattern,
            }
        }
        k => return Err(format!("unknown hole-kind '{k}' (expected black|gray)")),
    };

    let crash = match f.get("crash") {
        Some(raw) => parse_crash_list(raw)?,
        None => Vec::new(),
    };
    let weak_byzantine = match f.get("weak-byzantine") {
        Some(raw) => parse_usize_list(raw, "weak-byzantine")?,
        None => Vec::new(),
    };
    let strong_byzantine = match f.get("strong-byzantine") {
        Some(raw) => parse_usize_list(raw, "strong-byzantine")?,
        None => Vec::new(),
    };
    let fault_bound = num(&f, "fault-bound")?;

    let dynamics = match f.get("dynamics") {
        Some(raw) => parse_dynamics(raw)?,
        None => Dynamics::Static,
    };

    let default_agents = match &placement {
        Placement::Explicit { positions } => positions.len(),
        _ => match topology {
            TopologySpec::Ring { .. } | TopologySpec::Tree { .. } => {
                (holes.len() + 1 + weak_byzantine.len() + strong_byzantine.len() + crash.len())
                    .max(2)
            }
            _ => (holes.len() + 3 + weak_byzantine.len() + strong_byzantine.len() + crash.len())
                .max(4),
        },
    };
    let agents = num(&f, "agents")?.unwrap_or(default_agents);
    let max_steps = num(&f, "max-steps")?.unwrap_or(10_000);
    if max_steps > bhs_core::graph_bhs::MAX_GRAPH_STEPS {
        return Err(format!(
            "--max-steps must be at most {}",
            bhs_core::graph_bhs::MAX_GRAPH_STEPS
        ));
    }

    let config = GraphBhsConfig {
        topology,
        agents,
        timing,
        policy,
        placement,
        comm,
        tokens_per_agent,
        hole_kind,
        holes,
        black_links,
        crash,
        weak_byzantine,
        strong_byzantine,
        fault_bound,
        dynamics,
    };

    let mut sim = GraphBhsSim::new(config)?;
    let outcome = sim.run(max_steps);
    if f.contains_key("out") {
        write(
            f.get("out"),
            &serde_json::to_string_pretty(&sim.run_file()).unwrap(),
        )?;
    }
    println!("{}", serde_json::to_string(&sim.summary()).unwrap());

    Ok(match outcome {
        GraphOutcome::Solved => ExitCode::SUCCESS,
        GraphOutcome::Failed => ExitCode::from(1),
        GraphOutcome::Running | GraphOutcome::Incomplete => ExitCode::from(2),
    })
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match (
        args.first().map(String::as_str),
        args.get(1).map(String::as_str),
    ) {
        (Some("divide"), Some("run")) => run(&args[2..]),
        (Some("divide"), Some("verify")) => verify_cmd(&args[2..]),
        (Some("divide"), Some("replay")) => replay(&args[2..]),
        (Some("graph"), Some("run")) => graph_run(&args[2..]),
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    result.unwrap_or_else(|e| {
        eprintln!("error: {e}");
        ExitCode::from(2)
    })
}
