import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initSync, DivideEngine, verify_divide } from '../assets/wasm/ring_bhs.js?v=4';

initSync({ module: await readFile(new URL('../assets/wasm/ring_bhs_bg.wasm', import.meta.url)) });
const run = (cfg, pick) => { const e = new DivideEngine(JSON.stringify(cfg)); let s = JSON.parse(e.snapshot()); while (!s.finished) s = JSON.parse(e.step(pick(s))); return [e, s]; };
const alternate = s => s.enabled.find(a => a !== (s.last?.agent ?? 1)) ?? s.enabled[0];

test('Wasm Divide reproduces the hand trace n=6, hole v4 (docs/divide.md)', () => {
  const [e, s] = run({ nodes: 6, black_hole: 4 }, alternate);
  assert.equal(s.outcome, 'solved');
  assert.deepEqual(s.moves, [13, 4]);
  assert.equal(s.steps, 18);
  assert.deepEqual(s.agents.map(a => a.alive), [true, false]);
  assert.equal(s.agents[0].memory.known_hole, 4);
  assert.deepEqual(s.boards[5].note, { kind: 'found', hole: 4 });
  assert.equal(s.boards[0].ports[1], 'safe');
  assert.equal(s.boards[5].ports[1], 'active', 'the fatal probe leaves an active port');
  e.free();
});

test('native and Wasm agree: verify_divide passes for every hole, n = 3..9', () => {
  for (let n = 3; n <= 9; n++) for (let h = 1; h < n; h++) {
    const r = JSON.parse(verify_divide(n, h));
    assert.ok(r.passed, `n=${n} h=${h}: ${r.error}`);
    assert.ok(r.max_moves >= r.min_moves && r.terminal_states > 0);
  }
  const r9 = JSON.parse(verify_divide(9, 7));
  assert.deepEqual([r9.states, r9.terminal_states, r9.min_moves, r9.max_moves], [399, 7, 36, 49], 'same numbers as `ring-bhs divide verify --nodes 9`');
});

test('a delayed partner is reassigned through the whiteboard note', () => {
  const e = new DivideEngine(JSON.stringify({ nodes: 10, black_hole: 6 }));
  for (let i = 0; i < 3; i++) e.step(1);
  let s;
  do s = JSON.parse(e.step(0)); while (!s.last.events.some(x => x.kind === 'assign'));
  assert.deepEqual(s.boards[9].note, { kind: 'assign', stage: 2, right_target: 7, left_target: 8 });
  s = JSON.parse(e.step(1));
  assert.ok(s.last.events.some(x => x.kind === 'adopt' && x.stage === 2 && x.target === 8));
  e.free();
});

test('run files replay through Rust and reject illegal or tampered schedules', () => {
  const [e] = run({ nodes: 12, black_hole: 5 }, s => s.enabled[s.steps % 3 === 0 ? s.enabled.length - 1 : 0]);
  const file = JSON.parse(e.export());
  assert.equal(file.format, 'ring-bhs-divide-run');
  const r = DivideEngine.replay(JSON.stringify(file));
  assert.deepEqual(JSON.parse(r.snapshot()).moves, file.moves);
  r.free();
  assert.throws(() => DivideEngine.replay(JSON.stringify({ ...file, schedule: [...file.schedule, 0] })), /not enabled/);
  assert.throws(() => DivideEngine.replay(JSON.stringify({ ...file, moves: [1, 1] })), /differ/);
  assert.throws(() => DivideEngine.replay(JSON.stringify({ ...file, version: 9 })), /version/);
  assert.throws(() => new DivideEngine(JSON.stringify({ nodes: 5, black_hole: 0 })), /other than home/);
  e.free();
});
