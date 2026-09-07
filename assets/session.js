import { Engine } from './wasm/ring_bhs.js?v=3';

export const ACTIONS = ['silence', 'false0', 'false1'];
export const POLICIES = [...ACTIONS, 'alternate'];
export const actionLabel = action => ({ silence: 'Omit write', false0: 'False port 0', false1: 'False port 1', alternate: 'Alternate ports' })[action];
export const key = (event, agent) => `${event}:${agent}`;

function validPolicy(value) { if (!POLICIES.includes(value)) throw new Error('Unknown default action.'); return value; }
function validateOverride(rule, config) {
  if (!rule || !Number.isInteger(rule.event) || rule.event < 0 || rule.event >= 100000 || !config.byzantine.includes(rule.agent) || !ACTIONS.includes(rule.action)) {
    throw new Error('Invalid override: choose an event from 1–100000, a Byzantine agent, and an allowed message action.');
  }
  return { event: rule.event, agent: rule.agent, action: rule.action };
}

export class Session {
  constructor(config) {
    this.engine = new Engine(JSON.stringify(config));
    this.state = JSON.parse(this.engine.snapshot());
    this.config = this.state.config;
    this.policies = Object.fromEntries(this.config.byzantine.map(id => [id, 'silence']));
    this.overrides = new Map();
    this.transitions = [];
    this.frames = [];
    this.cursor = 0;
  }
  dispose() { this.engine.free(); }
  setPolicy(agent, policy) {
    if (!this.config.byzantine.includes(agent)) throw new Error('Only Byzantine agents have adversarial defaults.');
    this.policies[agent] = validPolicy(policy);
  }
  setOverride(rule) {
    rule = validateOverride(rule, this.config);
    this.rewindEvent(rule.event);
    this.overrides.set(key(rule.event, rule.agent), rule);
  }
  removeOverride(event, agent) {
    this.rewindEvent(event);
    this.overrides.delete(key(event, agent));
  }
  rewindEvent(event) {
    const round = this.frames.findIndex(frame => frame.phase === 'write' && frame.event === event);
    if (round >= 0) {
      if (this.cursor > round) this.seek(round);
      this.transitions.length = round;
      this.frames.length = round;
    }
  }
  resolve(pending) {
    const rule = this.overrides.get(key(pending.event, pending.agent));
    if (rule) {
      if (!pending.allowed.includes(rule.action)) throw new Error(`Event ${pending.event + 1}, A${pending.agent + 1}: that port leads to the actual black hole. Correct the override or choose a legal action here.`);
      return rule.action;
    }
    let action = this.policies[pending.agent] || 'silence';
    if (action === 'alternate') action = pending.event % 2 ? 'false1' : 'false0';
    return pending.allowed.includes(action) ? action : 'silence';
  }
  advance(decisions = null) {
    if (this.cursor >= 100000) throw new Error('This replay has reached 100,000 rounds. Export it, then create a new run to continue experimenting.');
    const historical = decisions === null && this.cursor < this.transitions.length;
    const batch = decisions ?? (historical ? this.transitions[this.cursor] : this.state.pending.map(p => ({ agent: p.agent, action: this.resolve(p) })));
    const next = JSON.parse(this.engine.step(JSON.stringify(batch)));
    if (!historical) {
      this.transitions.length = this.cursor;
      this.frames.length = this.cursor;
      this.transitions.push(structuredClone(batch));
      this.frames.push({ event: this.state.event, phase: this.state.phase });
    }
    this.cursor++;
    this.state = next;
    return next;
  }
  seek(round) {
    if (!Number.isInteger(round) || round < 0 || round > this.transitions.length) throw new Error('Replay round is outside this run.');
    const candidate = new Engine(JSON.stringify(this.config));
    try {
      for (let i = 0; i < round; i++) candidate.apply(JSON.stringify(this.transitions[i]));
      const state = JSON.parse(candidate.snapshot());
      this.engine.free();
      this.engine = candidate;
      this.state = state;
      this.cursor = round;
    } catch (error) { candidate.free(); throw error; }
  }
  advanceTour(count) {
    if (this.cursor !== this.transitions.length || this.cursor + count > 100000) throw new Error('Tour must append within the replay limit.');
    const batch = JSON.parse(this.engine.autoplay(count));
    this.transitions.push(...batch.transitions); this.frames.push(...batch.frames);
    this.cursor += batch.transitions.length; this.state = batch.state;
    return this.state;
  }
  export() {
    return {
      format: 'ring-bhs-run', version: 2, protocol: this.config.algorithm, config: this.config,
      policies: this.policies, overrides: [...this.overrides.values()],
      transitions: this.transitions, cursor: this.cursor,
    };
  }
  static import(data) {
    if (!data || data.format !== 'ring-bhs-run' || data.version !== 2 || !['one_two_two', 'two_forward_one_back', 'timed_scouts'].includes(data.protocol) || data.protocol !== data.config?.algorithm || !Array.isArray(data.transitions) || data.transitions.length > 100000 || !Array.isArray(data.overrides) || data.overrides.length > 100000 || !data.policies || typeof data.policies !== 'object' || Array.isArray(data.policies)) {
      throw new Error('Import requires an algorithm-tagged run (version 2). Old group-scout runs use a different algorithm and cannot be replayed here.');
    }
    const candidate = new Session(data.config);
    try {
      for (const [agent, policy] of Object.entries(data.policies)) candidate.setPolicy(Number(agent), policy);
      for (const rule of data.overrides) {
        const validated = validateOverride(rule, candidate.config);
        const k = key(validated.event, validated.agent);
        if (candidate.overrides.has(k)) throw new Error('Duplicate scheduled action.');
        candidate.overrides.set(k, validated);
      }
      for (const batch of data.transitions) {
        if (!Array.isArray(batch) || batch.length > 26) throw new Error('Invalid recorded writing event.');
        candidate.advance(batch);
      }
      candidate.seek(data.cursor);
      return candidate;
    } catch (error) { candidate.dispose(); throw error; }
  }
}
