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

  get done() {
    return this.state.outcome !== 'running';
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
    if (this.done || this.history.length >= MAX_REPLAY_STEPS) return this.state;
    const next = JSON.parse(this.engine.step_once());
    this.history.push(next);
    this.cursor = this.history.length - 1;
    return next;
  }

  advanceRound() {
    const count = this.config.timing === 'sync' ? 1 : Math.max(1, this.config.agents || 1);
    for (let i = 0; i < count; i++) {
      if (this.done) break;
      this.advance();
    }
    return this.state;
  }

  seek(idx) {
    const target = Math.max(0, Math.min(this.history.length - 1, Math.trunc(idx)));
    this.cursor = target;
    return this.state;
  }

  export() {
    return JSON.parse(this.engine.export_run());
  }
}
