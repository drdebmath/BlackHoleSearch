import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initSync, GraphEngine } from '../assets/wasm/ring_bhs.js';
import { GraphSession } from '../assets/graph-session.js';
import { BHS_SCHEMA, EXAMPLES, buildGraphConfig, locksForAlgorithm } from '../assets/settings.js';

initSync({ module: await readFile(new URL('../assets/wasm/ring_bhs_bg.wasm', import.meta.url)) });

test('GraphEngine exposes all 6 topologies with finite normalized layouts and solves', () => {
  const cases = [
    { topology: { kind: 'ring', nodes: 8 }, agents: 3, holes: [4] },
    { topology: { kind: 'tree', nodes: 7, branching: 2 }, agents: 3, holes: [6] },
    { topology: { kind: 'grid', rows: 3, cols: 3 }, agents: 3, holes: [8] },
    { topology: { kind: 'complete', nodes: 5 }, agents: 3, holes: [3] },
    { topology: { kind: 'hypercube', dim: 3 }, agents: 3, holes: [7] },
    { topology: { kind: 'arbitrary', nodes: 6, edges: [[0,1],[1,2],[2,3],[3,4],[4,5],[5,0],[1,4],[2,5]] }, agents: 3, holes: [3] },
  ];
  for (const cfg of cases) {
    const eng = new GraphEngine(JSON.stringify(cfg));
    const s0 = JSON.parse(eng.snapshot());
    assert.equal(s0.layout.length, s0.nodes);
    for (const [x, y] of s0.layout) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y));
      assert.ok(Math.abs(x) <= 1.05 && Math.abs(y) <= 1.05);
    }
    const sEnd = JSON.parse(eng.run_steps(400));
    assert.equal(sEnd.outcome, 'solved', `${cfg.topology.kind}: ${sEnd.outcome} (${sEnd.note})`);
    assert.deepEqual(sEnd.summary.discovered_holes, cfg.holes);
    eng.free();
  }
});

test('GraphEngine supports gray holes, black links, F2F, tokens, faults, and temporal dynamics', () => {
  const gray = new GraphEngine(JSON.stringify({
    topology: { kind: 'ring', nodes: 5 },
    agents: 5,
    timing: 'sync',
    comm: 'tokens',
    tokens_per_agent: 2,
    hole_kind: { kind: 'gray', period: 4, active_phase: 1, pattern: null },
    holes: [4],
  }));
  const gEnd = JSON.parse(gray.run_steps(100));
  assert.equal(gEnd.outcome, 'solved');
  assert.deepEqual(gEnd.summary.discovered_holes, [4]);
  assert.ok(gEnd.metrics.token_placements > 0);
  gray.free();

  const bl = new GraphEngine(JSON.stringify({
    topology: { kind: 'grid', rows: 2, cols: 3 },
    agents: 4,
    timing: 'sync',
    comm: 'whiteboard',
    holes: [],
    black_links: [[1, 4]],
  }));
  const bEnd = JSON.parse(bl.run_steps(400));
  assert.equal(bEnd.outcome, 'solved');
  assert.deepEqual(bEnd.summary.discovered_black_links, [[1, 4]]);
  bl.free();

  const f2f = new GraphEngine(JSON.stringify({
    topology: { kind: 'ring', nodes: 6 },
    agents: 3,
    timing: 'sync',
    comm: 'f2f',
    holes: [3],
  }));
  const fEnd = JSON.parse(f2f.run_steps(400));
  assert.equal(fEnd.outcome, 'solved');
  assert.ok(fEnd.metrics.f2f_exchanges > 0);
  f2f.free();

  const temporal = new GraphEngine(JSON.stringify({
    topology: { kind: 'ring', nodes: 6 },
    agents: 4,
    timing: 'sync',
    placement: { kind: 'dispersed' },
    holes: [3],
    dynamics: { kind: 'one_interval' },
    crash: [{ agent: 3, at_step: 2 }],
  }));
  const t0 = JSON.parse(temporal.snapshot());
  assert.ok(t0.edges.every(e => Array.isArray(e.presence) && e.presence.length === 24));
  const tEnd = JSON.parse(temporal.run_steps(400));
  assert.equal(tEnd.outcome, 'solved');
  temporal.free();
});

test('async graph snapshots and replay advance edge presence by logical round', () => {
  const session = new GraphSession({
    topology: { kind: 'ring', nodes: 6 }, agents: 2, holes: [3],
    dynamics: { kind: 'periodic', period: 2 },
  });
  const first = session.state.edges[0].available;
  session.advance();
  assert.equal(session.state.rounds, 0);
  assert.equal(session.state.edges[0].available, first);
  session.advanceRound();
  assert.equal(session.state.step, 2);
  assert.equal(session.state.rounds, 1);
  assert.equal(session.state.edges[0].available, !first);
  assert.equal(session.state.summary.node_ids, 'labelled');
  assert.deepEqual(session.export().summary.knowledge, {
    n: 6, m: 6, k: 2, expected_holes: 1, expected_black_links: 0, fault_bound: 0,
  });
  session.dispose();
});

test('dense temporal graphs sample only the requested presence strip', () => {
  const session = new GraphSession({
    topology: { kind: 'complete', nodes: 24 }, agents: 2, holes: [3],
    dynamics: { kind: 'one_interval_seeded', seed: 7 },
  });
  const { layout, edges } = session.state;
  assert.equal(edges.filter(edge => edge.available).length, 23);
  assert.ok(edges.every(edge => edge.presence == null));
  const edge = edges.find(edge => !edge.available);
  assert.deepEqual(session.edgePresence(edge).slice(0, 4), [false, true, false, true]);
  assert.deepEqual(session.advanceRound().layout, layout);
  assert.ok(session.state.edges.every(edge => edge.available));
  session.dispose();
});

test('replay cap ends playback and lets the user scrub back', () => {
  const session = Object.assign(Object.create(GraphSession.prototype), {
    engine: { step_once: () => '{"outcome":"running"}' },
    history: [{ outcome: 'running' }],
    cursor: 0,
  });
  for (let i = 0; i < 4_001 && !session.done; i++) session.advance();
  assert.equal(session.cursor, 4_000);
  assert.equal(session.done, true);
  assert.equal(session.replayLimited, true);
  session.advance();
  assert.equal(session.cursor, 4_000);
  session.seek(3_999);
  assert.equal(session.done, false);
  session.advance();
  assert.equal(session.done, true);
});

test('all graph examples validate and gray settings enforce synchronous timing', () => {
  const defaults = Object.fromEntries(BHS_SCHEMA.SETTINGS.map(s => [s.key, s.value]));
  for (const example of EXAMPLES.filter(ex => ex.algorithm === 'graph_bhs')) {
    const values = { ...defaults, ...example.settings, algorithm: example.algorithm };
    const engine = new GraphEngine(JSON.stringify(buildGraphConfig(values, example.byzantine)));
    engine.free();
  }
  const values = { ...defaults, algorithm: 'graph_bhs', hole_kind: 'gray', fault_kind: 'crash', timing: 'async' };
  assert.equal(locksForAlgorithm('graph_bhs', values).timing.value, 'sync');
  const config = buildGraphConfig(values, [1]);
  assert.equal(config.timing, 'sync');
  assert.deepEqual(config.crash, []);
  assert.throws(() => new GraphEngine(JSON.stringify({ ...config, timing: 'async' })),
    /gray holes require synchronous timing/);
});
