import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initSync, Engine } from '../assets/wasm/ring_bhs.js';
import { Session } from '../assets/session.js';

initSync({ module: await readFile(new URL('../assets/wasm/ring_bhs_bg.wasm', import.meta.url)) });
const config = { nodes: 10, black_hole: 5, agents: 5, byzantine: [0, 1] };
function finish(s) { while (s.state.phase !== 'done') { assert.ok(s.cursor < 600); s.advance(); } }

test('the actual compiled Wasm executes a complete ring search', () => {
  const s = new Session(config);
  s.setPolicy(0, 'alternate'); s.setPolicy(1, 'false1');
  finish(s);
  assert.equal(s.state.inferred_hole, 5);
  assert.equal(s.state.visited.filter(Boolean).length, 9);
  assert.equal(s.state.edges.filter(e => e === 'dangerous').length, 2);
  assert.equal(s.state.agents.filter(a => !a.alive).length, 2);
  assert.ok(s.state.agents.some(a => !a.byzantine && a.alive));
  s.dispose();
});

test('rewinding and replaying reproduces the same Rust state exactly', () => {
  const s = new Session(config); s.setPolicy(0, 'false1'); finish(s);
  const final = s.engine.snapshot(), length = s.cursor;
  for (const round of [0, 1, 3, 10, 20]) {
    s.seek(round);
    while (s.cursor < length) s.advance();
    assert.equal(s.engine.snapshot(), final);
  }
  s.dispose();
});

test('a manual action at an earlier round branches and replaces later execution', () => {
  const s = new Session(config); finish(s); const oldLength = s.cursor;
  s.seek(0);
  s.advance([{ agent: 0, action: 'false1' }, { agent: 1, action: 'silence' }]);
  assert.equal(s.transitions.length, 1);
  assert.ok(oldLength > 1);
  assert.equal(s.state.target, 9);
  finish(s);
  assert.equal(s.state.inferred_hole, 5);
  s.dispose();
});

test('export/import preserves all recorded decisions, future overrides, and cursor', () => {
  const s = new Session(config); s.setPolicy(0, 'alternate');
  s.setOverride({ event: 99, agent: 1, action: 'false1' });
  finish(s); s.seek(10);
  const exported = JSON.parse(JSON.stringify(s.export()));
  const restored = Session.import(exported);
  assert.deepEqual(restored.export(), exported);
  assert.equal(restored.engine.snapshot(), s.engine.snapshot());
  finish(s); finish(restored);
  assert.equal(restored.engine.snapshot(), s.engine.snapshot());
  restored.dispose(); s.dispose();
});

test('an illegal explicit scheduled lie stops atomically; a default falls back to silence', () => {
  const s = new Session({ ...config, black_hole: 1 });
  s.setPolicy(0, 'false0'); assert.equal(s.resolve(s.state.pending[0]), 'silence');
  s.setOverride({ event: 0, agent: 0, action: 'false0' });
  assert.throws(() => s.advance(), /actual black hole/);
  assert.equal(s.cursor, 0); assert.equal(s.state.round, 0);
  s.removeOverride(0, 0); s.advance();
  assert.equal(s.state.decisions[0].action, 'silence'); s.dispose();
});

test('editing an executed event rewinds before the write and discards its continuation', () => {
  const s = new Session(config); for (let i = 0; i < 12; i++) s.advance();
  s.setOverride({ event: 0, agent: 0, action: 'false1' });
  assert.equal(s.cursor, 0); assert.equal(s.transitions.length, 0);
  s.advance(); assert.equal(s.state.target, 9); s.dispose();
});

test('editing a recorded future event while rewound invalidates the affected future', () => {
  const s = new Session(config); finish(s); s.seek(0);
  s.setOverride({ event: 0, agent: 0, action: 'false1' });
  assert.equal(s.transitions.length, 0);
  s.advance(); assert.equal(s.state.target, 9);
  finish(s); s.seek(0);
  const frame = s.frames.findIndex(f => f.phase === 'write' && f.event === 2);
  assert.ok(frame > 0);
  s.setOverride({ event: 2, agent: 0, action: 'silence' });
  assert.equal(s.cursor, 0); assert.equal(s.transitions.length, frame);
  finish(s); assert.equal(s.state.inferred_hole, 5);
  s.dispose();
});

test('Rust rejects forged IDs, forbidden actions, malformed configuration, and extra fields', () => {
  assert.throws(() => new Engine(JSON.stringify({ ...config, movement: 'arbitrary' })));
  const s = new Session(config);
  for (const batch of [
    [{ agent: 4, action: 'silence' }],
    [{ agent: 0, action: 'teleport' }, { agent: 1, action: 'silence' }],
    [{ agent: 0, action: 'silence', node: 5 }, { agent: 1, action: 'silence' }],
    [{ agent: 0, action: 'silence' }, { agent: 0, action: 'false0' }],
  ]) assert.throws(() => s.advance(batch));
  assert.equal(s.cursor, 0); s.dispose();
});

test('import rejects tampered execution and malformed schedules', () => {
  const s = new Session(config); s.advance();
  const copy = () => structuredClone(s.export());
  let data = copy(); data.transitions[0][0].action = 'false_safe'; assert.throws(() => Session.import(data));
  data = copy(); data.cursor = 100; assert.throws(() => Session.import(data));
  data = copy(); data.overrides.push({ event: 0, agent: 4, action: 'silence' }); assert.throws(() => Session.import(data));
  data = copy(); data.policies[4] = 'silence'; assert.throws(() => Session.import(data));
  data = copy(); data.version = 2; assert.throws(() => Session.import(data));
  s.dispose();
});

test('random legal choices over larger rings retain the invariants', () => {
  let seed = 7381;
  const random = max => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % max; };
  for (let run = 0; run < 80; run++) {
    const nodes = 3 + random(38), agents = 3 + random(18), f = random(agents - 2), bh = 1 + random(nodes - 1);
    const ids = Array.from({ length: agents }, (_, id) => id);
    for (let i = ids.length - 1; i > 0; i--) { const j = random(i + 1); [ids[i], ids[j]] = [ids[j], ids[i]]; }
    const s = new Session({ nodes, agents, black_hole: bh, byzantine: ids.slice(0, f) });
    while (s.state.phase !== 'done') {
      assert.ok(s.cursor < 600);
      s.advance(s.state.pending.map(p => ({ agent: p.agent, action: p.allowed[random(p.allowed.length)] })));
      s.state.edges.forEach((edge, i) => { if (edge === 'dangerous') assert.ok(i === bh || (i + 1) % nodes === bh); });
    }
    assert.equal(s.state.inferred_hole, bh);
    assert.equal(s.state.visited.filter(Boolean).length, nodes - 1);
    assert.ok(s.state.agents.some(a => a.alive && !a.byzantine));
    assert.equal(s.state.agents.filter(a => !a.alive).length, 2);
    s.dispose();
  }
});
