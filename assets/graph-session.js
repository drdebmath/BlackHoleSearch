/* Replayable session wrapper around Rust/WASM GraphEngine (graph_bhs).
 * Stores snapshots per step for instant timeline scrubbing and step-back. */
import { GraphEngine } from './wasm/ring_bhs.js';

const MAX_REPLAY_STEPS = 4000;

export class GraphSession {
  constructor(config) {
    this.config = structuredClone(config);
    this.engine = new GraphEngine(JSON.stringify(this.config));
    const initial = JSON.parse(this.engine.snapshot());
    this.history = [initial];
    this.cursor = 0;
  }

  get state() {
    return this.history[this.cursor];
  }

  get maxCursor() {
    return this.history.length - 1;
  }

  get replayLimited() {
    return this.cursor === MAX_REPLAY_STEPS && this.state.outcome === 'running';
  }

  get done() {
    return this.state.outcome !== 'running' || this.replayLimited;
  }

  dispose() {
    this.engine?.free();
    this.engine = null;
  }

  advance() {
    if (this.cursor < this.history.length - 1) {
      this.cursor++;
      return this.state;
    }
    if (this.done) return this.state;
    const next = JSON.parse(this.engine.step_once());
    this.history.push(next);
    this.cursor = this.history.length - 1;
    return next;
  }

  advanceRound() {
    const round = this.state.rounds;
    while (!this.done && this.state.rounds === round) this.advance();
    return this.state;
  }

  seek(idx) {
    const target = Math.max(0, Math.min(this.history.length - 1, Math.trunc(idx)));
    this.cursor = target;
    return this.state;
  }

  edgePresence(edge) {
    return edge.presence ?? JSON.parse(this.engine.edge_presence(edge.id, this.state.rounds));
  }

  export() {
    return JSON.parse(this.engine.export_run());
  }
}
