//! Native CLI. Currently exposes the Divide baseline (core/src/divide.rs).
//!
//! ring-bhs divide run    --nodes N --hole H [--policy round-robin|random|favor0|favor1]
//!                        [--seed S] [--schedule 0,1,1,...] [--max-steps K] [--out FILE]
//! ring-bhs divide verify --nodes N [--hole H] [--out FILE]
//! ring-bhs divide replay FILE
use ring_bhs::divide::{verify, DivideConfig, DivideSim, Outcome, Policy};
use std::collections::HashMap;
use std::process::ExitCode;

const USAGE: &str = "usage:
  ring-bhs divide run    --nodes N --hole H [--policy round-robin|random|favor0|favor1]
                         [--seed S] [--schedule 0,1,...] [--max-steps K] [--out FILE]
  ring-bhs divide verify --nodes N [--hole H] [--out FILE]
  ring-bhs divide replay FILE

Agent 0 (A1) explores clockwise, agent 1 (A2) counterclockwise. A schedule lists
which agent performs each atomic action. Moves and scheduler steps are reported
separately; neither is wall-clock time. Exit codes: 0 solved/passed,
1 failed, 2 incomplete or usage error.";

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

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match (
        args.first().map(String::as_str),
        args.get(1).map(String::as_str),
    ) {
        (Some("divide"), Some("run")) => run(&args[2..]),
        (Some("divide"), Some("verify")) => verify_cmd(&args[2..]),
        (Some("divide"), Some("replay")) => replay(&args[2..]),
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
