//! Browser bindings for the deterministic Black Hole Search engines.

use bhs_core::divide::{verify, DivideConfig, DivideSim};
use bhs_core::{graph_bhs, Simulation};
use wasm_bindgen::prelude::*;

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
    pub fn autoplay(&mut self, rounds: usize) -> Result<String, JsValue> {
        self.simulation
            .autoplay(rounds)
            .map_err(|e| JsValue::from_str(&e))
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

#[wasm_bindgen]
pub fn verify_timed_case(
    nodes: usize,
    fault_bound: usize,
    black_hole: usize,
    faulty_scouts: usize,
) -> Result<String, JsValue> {
    bhs_core::verify_timed(nodes, fault_bound, black_hole, faulty_scouts)
        .map(|r| serde_json::to_string(&r).unwrap())
        .map_err(|e| JsValue::from_str(&e))
}
