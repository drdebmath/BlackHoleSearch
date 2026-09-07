import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initSync, Engine, verify_timed_case } from '../assets/wasm/ring_bhs.js?v=3';
import { Session } from '../assets/session.js';
import { choose, placementCount, placementWeight, executionCount } from '../assets/coverage.js';

initSync({ module: await readFile(new URL('../assets/wasm/ring_bhs_bg.wasm', import.meta.url)) });
const config = { algorithm: 'timed_scouts', nodes: 7, black_hole: 3, fault_bound: 2, agents: 6, byzantine: [0, 1] };

test('timed missions have one moving scout, home receipts, and a separate assessment round', () => {
  const s = new Session(config);
  for (let scout = 0; scout < 3; scout++) {
    assert.deepEqual(s.state.next_moves.map(m => m.agent), [scout]);
    s.advance(); assert.equal(s.state.agents[scout].node, 1);
    s.advance(); assert.equal(s.state.agents[scout].node, 0);
    assert.deepEqual(s.state.next_moves, []);
    s.advance();
    assert.equal(s.state.inferred_hole, null);
    assert.ok(s.state.agents.slice(3).every(a => a.node === 0 && a.known_hole === null));
  }
  assert.equal(s.state.operation, 'timed_assess');
  assert.deepEqual(s.state.receipts, [2]);
  assert.ok(s.state.board.filter(m => m.kind === 'return_ok').every(m => m.node === 0 && m.agent === 2));
  s.advance(); assert.equal(s.state.depth, 2);
  s.dispose();
});

test('guards wait for every slot despite visible scout deaths, then infer locally', () => {
  const s = new Session({ ...config, black_hole: 1 });
  for (let i = 0; i < 9; i++) {
    s.advance(); assert.equal(s.state.inferred_hole, null);
    assert.ok(s.state.agents.slice(3).every(a => a.node === 0 && a.known_hole === null));
  }
  s.advance(); assert.equal(s.state.inferred_hole, 1);
  assert.ok(s.state.agents.slice(3).every(a => a.known_hole === 1));
  s.dispose();
});

test('compiled Wasm checks every message branch for all classes in several f settings', () => {
  let branches = 0;
  for (const f of [1, 2, 3, 5, 12]) for (const hole of [1, 3, 6]) for (let b = 0; b <= f; b++) {
    const r = JSON.parse(verify_timed_case(7, f, hole, b));
    assert.equal(r.passed, true, JSON.stringify(r));
    assert.equal(r.losses, f + 1);
    assert.equal(r.honest_survivors, b + 1);
    assert.equal(r.rounds, hole * ((f + 1) * (hole + 2) + 1) + 4 * 5);
    assert.ok(executionCount(r) >= placementWeight(f, b));
    branches += r.branches;
  }
  assert.ok(branches > 10000);
});

test('symmetry classes count every placement with at most f faults exactly once', () => {
  for (let f = 1; f <= 12; f++) {
    let direct = 0n;
    for (let k = 0; k <= f; k++) direct += choose(2 * f + 2, k);
    assert.equal(placementCount(f), direct);
  }
  assert.equal(placementCount(1), 5n);
  assert.equal(placementCount(2), 22n);
});

test('batched autoplay retains every round and decision for exact replay and export', () => {
  const tour = new Session(config);
  while (!tour.state.demo_complete) tour.advanceTour(7);
  const final = tour.engine.snapshot();
  const rounds = tour.cursor;
  assert.equal(rounds, 3 * (3 * 5 + 1) + 2 * 5);
  assert.equal(tour.transitions.length, rounds);
  assert.equal(tour.frames.length, rounds);
  assert.ok(tour.state.decisions.some(d => d.action !== 'silence'));
  const copy = Session.import(JSON.parse(JSON.stringify(tour.export())));
  assert.equal(copy.engine.snapshot(), final);
  copy.seek(3); while (copy.cursor < rounds) copy.advance();
  assert.equal(copy.engine.snapshot(), final);
  tour.dispose(); copy.dispose();
});

test('known-hole patrol is periodic and every surviving honest guard sees every safe node', () => {
  const s = new Session({ ...config, byzantine: [3, 5] });
  while (!s.state.demo_complete) s.advanceTour(100);
  const first = s.state.next_moves;
  for (let i = 0; i < 2 * (config.nodes - 2); i++) s.advance();
  assert.equal(s.state.patrol_cycles, 2);
  assert.deepEqual(s.state.next_moves, first);
  assert.ok(s.state.agents.filter(a => a.alive && !a.byzantine).every(a => a.seen.filter(Boolean).length === config.nodes - 1));
  s.dispose();
});

test('general-mode validation rejects excess faults, duplicate IDs and forged return records', () => {
  for (const changes of [{ fault_bound: 0 }, { fault_bound: 13 }, { agents: 5 }, { byzantine: [0, 1, 2] }, { byzantine: [0, 0] }, { byzantine: [6] }]) {
    assert.throws(() => new Engine(JSON.stringify({ ...config, ...changes })));
  }
  const s = new Session(config);
  assert.throws(() => s.advance([{ agent: 0, action: 'return_ok' }]));
  assert.equal(s.cursor, 0);
  assert.throws(() => verify_timed_case(1000000, 1000000, 1, 0));
  s.dispose();
});
