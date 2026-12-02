/* tslint:disable */
/* eslint-disable */
export function verify_timed_case(nodes: number, fault_bound: number, black_hole: number, faulty_scouts: number): string;
export function verify_divide(nodes: number, black_hole: number): string;
/**
 * Wasm interface used by the viewer (`assets/divide.js`).
 */
export class DivideEngine {
  free(): void;
  constructor(config: string);
  step(agent: number): string;
  export(): string;
  static replay(file: string): DivideEngine;
  schedule(): Uint32Array;
  snapshot(): string;
}
export class Engine {
  free(): void;
  constructor(config: string);
  step(decisions: string): string;
  apply(decisions: string): void;
  /**
   * Batched representative tour; all moves still execute in Rust. The full
   * decision history is returned so exported tours replay exactly.
   */
  autoplay(rounds: number): string;
  snapshot(): string;
}
/**
 * WebAssembly wrapper for the general-graph Black Hole Search engine (`graph_bhs`).
 */
export class GraphEngine {
  free(): void;
  export_run(): string;
  step_round(): string;
  edge_presence(edge: number, round: number): string;
  constructor(config_json: string);
  snapshot(): string;
  run_steps(max_steps: number): string;
  step_once(): string;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
  readonly memory: WebAssembly.Memory;
  readonly __wbg_divideengine_free: (a: number, b: number) => void;
  readonly __wbg_engine_free: (a: number, b: number) => void;
  readonly __wbg_graphengine_free: (a: number, b: number) => void;
  readonly divideengine_export: (a: number, b: number) => void;
  readonly divideengine_new: (a: number, b: number, c: number) => void;
  readonly divideengine_replay: (a: number, b: number, c: number) => void;
  readonly divideengine_schedule: (a: number, b: number) => void;
  readonly divideengine_snapshot: (a: number, b: number) => void;
  readonly divideengine_step: (a: number, b: number, c: number) => void;
  readonly engine_apply: (a: number, b: number, c: number, d: number) => void;
  readonly engine_autoplay: (a: number, b: number, c: number) => void;
  readonly engine_new: (a: number, b: number, c: number) => void;
  readonly engine_snapshot: (a: number, b: number) => void;
  readonly engine_step: (a: number, b: number, c: number, d: number) => void;
  readonly graphengine_edge_presence: (a: number, b: number, c: number, d: number) => void;
  readonly graphengine_export_run: (a: number, b: number) => void;
  readonly graphengine_new: (a: number, b: number, c: number) => void;
  readonly graphengine_run_steps: (a: number, b: number, c: number) => void;
  readonly graphengine_snapshot: (a: number, b: number) => void;
  readonly graphengine_step_once: (a: number, b: number) => void;
  readonly graphengine_step_round: (a: number, b: number) => void;
  readonly verify_divide: (a: number, b: number, c: number) => void;
  readonly verify_timed_case: (a: number, b: number, c: number, d: number, e: number) => void;
  readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
  readonly __wbindgen_export_0: (a: number, b: number, c: number) => void;
  readonly __wbindgen_export_1: (a: number, b: number) => number;
  readonly __wbindgen_export_2: (a: number, b: number, c: number, d: number) => number;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;
/**
* Instantiates the given `module`, which can either be bytes or
* a precompiled `WebAssembly.Module`.
*
* @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
*
* @returns {InitOutput}
*/
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
* If `module_or_path` is {RequestInfo} or {URL}, makes a request and
* for everything else, calls `WebAssembly.instantiate` directly.
*
* @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
*
* @returns {Promise<InitOutput>}
*/
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
